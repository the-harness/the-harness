import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { brand } from "../../packages/brand/src/index.ts";
import { describe, expect, it, vi } from "vite-plus/test";
import type { AgentPresetId } from "../../packages/agent-preset/src/types.ts";
import type { ModelId, ModelProviderId } from "../../packages/model/src/index.ts";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import type { TransportCallOptions } from "../../packages/transport/src/index.ts";
import { createOwnerMeta } from "../helpers/access.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";

describe("default model and model favorites persistence", () => {
  it("remembers DefaultModelField across new conversations and restarts, and persists favorites", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "harness-model-defaults-"));
    const modules = await createHarnessModules({
      aliases: [
        { find: /^vue$/, replacement: resolve("node_modules/vue/dist/vue.runtime.esm-bundler.js") },
        { find: /^reactivity$/, replacement: resolve("apps/web/src/reactivity.ts") },
      ],
    });
    vi.stubEnv("HARNESS_DATA_DIR", dataDir);
    vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
    vi.stubEnv("DEEPSEEK_API_KEY", undefined);

    try {
      const { load } = modules;
      const [
        web,
        di,
        variants,
        providers,
        mock,
        presets,
        digest,
        sessions,
        selection,
        uiSelection,
        uiSessions,
        uiDigest,
        uiPresets,
        uiConfig,
        serverConfig,
        sqliteMod,
        configWorkbench,
        favoritesContract,
        rpc,
        stream,
        sync,
        transport,
        reactivity,
        meta,
      ] = await Promise.all([
        load<typeof import("../../apps/web/src/server/scope.ts")>("/apps/web/src/server/scope.ts"),
        load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
        load<typeof import("../../packages/variants/src/index.ts")>(
          "/packages/variants/src/index.ts",
        ),
        load<typeof import("../../packages/model-provider/src/index.ts")>(
          "/packages/model-provider/src/index.ts",
        ),
        load<typeof import("../../packages/mock-llm/src/index.ts")>(
          "/packages/mock-llm/src/index.ts",
        ),
        load<typeof import("../../packages/agent-preset/src/index.ts")>(
          "/packages/agent-preset/src/index.ts",
        ),
        load<typeof import("../../packages/session-digest/src/index.ts")>(
          "/packages/session-digest/src/index.ts",
        ),
        load<typeof import("../../packages/session-manager/src/index.ts")>(
          "/packages/session-manager/src/index.ts",
        ),
        load<typeof import("../../packages/model-selection/src/index.ts")>(
          "/packages/model-selection/src/index.ts",
        ),
        load<typeof import("../../packages/model-selection/src/ui/index.ts")>(
          "/packages/model-selection/src/ui/index.ts",
        ),
        load<typeof import("../../packages/session-manager/src/ui/index.ts")>(
          "/packages/session-manager/src/ui/index.ts",
        ),
        load<typeof import("../../packages/session-digest/src/ui.ts")>(
          "/packages/session-digest/src/ui.ts",
        ),
        load<typeof import("../../packages/agent-preset/src/ui/index.ts")>(
          "/packages/agent-preset/src/ui/index.ts",
        ),
        load<typeof import("../../packages/config/src/ui/index.ts")>(
          "/packages/config/src/ui/index.ts",
        ),
        load<typeof import("../../packages/config/src/index.ts")>("/packages/config/src/index.ts"),
        load<typeof import("../../packages/sqlite/src/index.ts")>("/packages/sqlite/src/index.ts"),
        load<typeof import("../../packages/config/src/workbench.ts")>(
          "/packages/config/src/workbench.ts",
        ),
        load<typeof import("../../packages/model-favorites/src/contract.ts")>(
          "/packages/model-favorites/src/contract.ts",
        ),
        load<typeof import("../../packages/rpc/src/index.ts")>("/packages/rpc/src/index.ts"),
        load<typeof import("../../packages/stream/src/index.ts")>("/packages/stream/src/index.ts"),
        load<typeof import("../../packages/state-sync/src/index.ts")>(
          "/packages/state-sync/src/index.ts",
        ),
        load<typeof import("../../packages/transport/src/index.ts")>(
          "/packages/transport/src/index.ts",
        ),
        load<typeof import("reactivity")>("/apps/web/src/reactivity.ts"),
        createOwnerMeta(modules),
      ]);

      @variants.variant("test:model-defaults:acp")
      class MockAcpPreset extends presets.AgentPreset {
        declare readonly name: string;
        declare readonly description: string;
        declare readonly icon: typeof presets.DEFAULT_AGENT_PRESET_ICON;
        override prepare() {
          di.useServices([providers.ModelProviderManager]);
          di.useSetup(() => {
            const scope = di.inject(providers.ModelProviderManager).createProviderScope();
            scope.provide(
              providers.ModelProvider,
              di.createDescriptor(mock.ScriptedMockLlmProvider, {
                models: () => [
                  { id: brand<ModelId>("acp-sonnet"), provider: brand<ModelProviderId>("acp") },
                  { id: brand<ModelId>("acp-opus"), provider: brand<ModelProviderId>("acp") },
                ],
                handler: (ctx) => {
                  ctx.text("OK");
                },
              }),
            );
            reactivity.onScopeDispose(() => scope.dispose());
          });
        }
        override setup() {}
      }

      const acpPreset = MockAcpPreset.create({
        id: brand<AgentPresetId>("acp-test"),
        name: "ACP",
        description: "Isolated test models",
        icon: presets.DEFAULT_AGENT_PRESET_ICON,
      });

      const bootStack = async () => {
        const server = web.createServerScope();
        const client = di.Scope.createRoot();
        await server.ready();

        const rootScope = server
          .get(providers.ModelProviderManager)
          .createProviderScope(brand<ModelProviderId>("local:p"));
        rootScope.provide(
          providers.ModelProvider,
          di.createDescriptor(mock.ScriptedMockLlmProvider, {
            models: () => [
              { id: brand<ModelId>("local:p/m1"), provider: brand<ModelProviderId>("local:p") },
              { id: brand<ModelId>("local:p/m2"), provider: brand<ModelProviderId>("local:p") },
            ],
            handler: (ctx) => {
              ctx.text("OK");
            },
          }),
        );

        const registry = server.get(presets.AgentPresetRegistry);
        server.run(() => registry.usePreset(acpPreset));
        const normalPreset = [...registry.presets.values()].find((preset) => preset.id === "dsh")!;

        const routes = server.get(transport.ServerTransport);
        class MemoryTransport extends transport.TransportClient {
          override call(route: string, options?: TransportCallOptions) {
            return transport.dispatchServerCall(routes, route, { ...options, meta });
          }
          override stream(route: string, options?: TransportCallOptions) {
            return transport.dispatchServerStream(routes, route, { ...options, meta });
          }
        }

        client.provideAll([
          [transport.TransportClient, MemoryTransport],
          rpc.RpcClientService,
          stream.StreamClientService,
          sync.StateSyncClientService,
          uiConfig.UiConfigStoreService,
          uiConfig.UiConfigService,
          uiSessions.UiSessionManagerService,
          uiDigest.UiSessionDigestService,
          uiPresets.UiAgentPresetService,
          uiSelection.UiModelSelectionService,
        ]);
        client.setup(() => {
          configWorkbench.useConfigLayers();
        });
        await client.ready();

        const createDraft = async (preset: InstanceType<typeof presets.AgentPreset>) => {
          const id = brand<SessionId>(crypto.randomUUID());
          const record = server.get(digest.SessionDigestStore).get(id);
          record.set(presets.sessionPresetField, preset);
          await server.get(sessions.SessionManager).create({ id, draft: true });
          const scope = server.get(sessions.SessionManager).sessions.get(id)!.scope;
          await scope.ready();
          await expect
            .poll(() =>
              client
                .get(uiSessions.UiSessionManagerService)
                .sessions.value.some((item) => item.id === id),
            )
            .toBe(true);
          const picker = client.get(uiSelection.UiModelSelectionService).forSession(id);
          await picker.ensureModels();
          return { id, record, picker };
        };

        return { server, client, acpPreset, normalPreset, createDraft };
      };

      const firstBoot = await bootStack();
      try {
        const dshDraft1 = await firstBoot.createDraft(firstBoot.normalPreset);
        dshDraft1.picker.model.value = brand<ModelId>("local:p/m2");
        await expect
          .poll(() => dshDraft1.record.get(selection.sessionModelIdField))
          .toBe("local:p/m2");

        // Creating a new conversation remembers DefaultModelField.
        const dshDraft2 = await firstBoot.createDraft(firstBoot.normalPreset);
        await expect.poll(() => dshDraft2.picker.selectedModel.value?.id).toBe("local:p/m2");
        await expect
          .poll(() => dshDraft2.record.get(selection.sessionModelIdField))
          .toBe("local:p/m2");

        // Starring a model persists to SQLite and syncs via StateSync.
        const { favRpc, favState } = firstBoot.client.run(() => ({
          favRpc: firstBoot.client
            .get(rpc.RpcClientService)
            .use(favoritesContract.ModelFavoritesRpcContract),
          favState: firstBoot.client
            .get(sync.StateSyncClientService)
            .use(favoritesContract.ModelFavoritesStateSyncContract).models,
        }));
        await favRpc.set({ model: { provider: "local:p", id: "local:p/m2" }, starred: true });
        await expect
          .poll(() => favState.value)
          .toEqual([{ provider: "local:p", id: "local:p/m2" }]);
        await expect
          .poll(() =>
            firstBoot.server
              .get(serverConfig.ConfigStoreService)
              .bucket("ui")
              .get(uiSelection.DefaultModelField.name),
          )
          .toBe("local:p/m2");
        await firstBoot.server.get(sqliteMod.SqliteService).flush();
      } finally {
        firstBoot.client.dispose();
        firstBoot.server.dispose();
      }

      // Reboot from the same SQLite data directory and verify both defaults and favorites persist.
      const secondBoot = await bootStack();
      try {
        await expect
          .poll(() =>
            secondBoot.server
              .get(serverConfig.ConfigStoreService)
              .bucket("ui")
              .get(uiSelection.DefaultModelField.name),
          )
          .toBe("local:p/m2");
        await expect
          .poll(() =>
            secondBoot.client.run(() =>
              secondBoot.client
                .get(uiConfig.UiConfigStoreService)
                .useBucket("ui")
                .get(uiSelection.DefaultModelField.name),
            ),
          )
          .toBe("local:p/m2");

        await expect
          .poll(() =>
            secondBoot.client.run(
              () =>
                secondBoot.client.get(uiConfig.UiConfigService).use(uiSelection.DefaultModelField)
                  .value,
            ),
          )
          .toBe("local:p/m2");

        const dshDraft3 = await secondBoot.createDraft(secondBoot.normalPreset);
        await expect.poll(() => dshDraft3.picker.selectedModel.value?.id).toBe("local:p/m2");
        await expect
          .poll(() => dshDraft3.record.get(selection.sessionModelIdField))
          .toBe("local:p/m2");

        const favState = secondBoot.client.run(
          () =>
            secondBoot.client
              .get(sync.StateSyncClientService)
              .use(favoritesContract.ModelFavoritesStateSyncContract).models,
        );
        await expect
          .poll(() => favState.value)
          .toEqual([{ provider: "local:p", id: "local:p/m2" }]);
      } finally {
        secondBoot.client.dispose();
        secondBoot.server.dispose();
      }
    } finally {
      vi.unstubAllEnvs();
      await modules.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  }, 30_000);
});
