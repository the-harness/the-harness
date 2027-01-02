import { resolve } from "node:path";
import { brand } from "@harness/brand";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import type { AgentPresetId } from "../../packages/agent-preset/src/types.ts";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import type { TransportCallOptions } from "../../packages/transport/src/index.ts";
import { createOwnerMeta } from "../helpers/access.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";

describe("ACP model selection and persistence", () => {
  it("isolates ACP models per preset, remembers selections across sessions, and does not overwrite on startRun", async () => {
    const modules = await createHarnessModules({
      aliases: [
        { find: /^vue$/, replacement: resolve("node_modules/vue/dist/vue.runtime.esm-bundler.js") },
        { find: /^reactivity$/, replacement: resolve("apps/web/src/reactivity.ts") },
      ],
    });
    vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
    vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
    vi.stubEnv("DEEPSEEK_API_KEY", undefined);
    try {
      const load = modules.load;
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
        selectionSetups,
        uiSelection,
        uiSessions,
        uiDigest,
        uiPresets,
        rpc,
        sync,
        transport,
        llm,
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
        load<typeof import("../../packages/model-selection/src/setups.ts")>(
          "/packages/model-selection/src/setups.ts",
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
        load<typeof import("../../packages/rpc/src/index.ts")>("/packages/rpc/src/index.ts"),
        load<typeof import("../../packages/state-sync/src/index.ts")>(
          "/packages/state-sync/src/index.ts",
        ),
        load<typeof import("../../packages/transport/src/index.ts")>(
          "/packages/transport/src/index.ts",
        ),
        load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
        load<typeof import("reactivity")>("/apps/web/src/reactivity.ts"),
        createOwnerMeta(modules),
      ]);
      const server = web.createServerScope();
      const client = di.Scope.createRoot();
      try {
        await server.ready();
        const acpModels = reactivity.shallowRef([{ id: "acp-sonnet" }, { id: "acp-opus" }]);
        const requests: string[] = [];
        const provider = (
          manager: InstanceType<typeof providers.ModelProviderManager>,
          models: () => { id: string }[],
        ) => {
          const scope = manager.createProviderScope();
          scope.provide(
            providers.ModelProvider,
            di.createDescriptor(mock.ScriptedMockLlmProvider, {
              models,
              handler: (ctx) => {
                requests.push(ctx.request.model);
                ctx.text("OK");
              },
            }),
          );
          return scope;
        };
        provider(server.get(providers.ModelProviderManager), () => [{ id: "llm-default" }]);

        @variants.variant("test:model-selection:acp")
        class MockAcpPreset extends presets.AgentPreset.withFields({
          id: z.custom<AgentPresetId>((v) => typeof v === "string"),
          name: z.string(),
          description: z.string(),
          icon: z.object({ src: z.string(), monochrome: z.boolean().optional() }),
        }) {
          override prepare() {
            di.useServices([providers.ModelProviderManager, selection.ModelSelectionService]);
            selectionSetups.useModelSelectionSessionSync();
            di.useSetup(() => {
              const scope = provider(
                di.inject(providers.ModelProviderManager),
                () => acpModels.value,
              );
              reactivity.onScopeDispose(() => scope.dispose());
            });
          }
          override setup() {}
        }

        const registry = server.get(presets.AgentPresetRegistry);
        const acp = MockAcpPreset.create({
          id: brand<AgentPresetId>("acp-test"),
          name: "ACP",
          description: "Isolated test models",
          icon: presets.DEFAULT_AGENT_PRESET_ICON,
        });
        const normal = [...registry.presets.values()].find((preset) => preset.id === "dsh")!;
        server.run(() => registry.usePreset(acp));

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
          sync.StateSyncClientService,
          uiSessions.UiSessionManagerService,
          uiDigest.UiSessionDigestService,
          uiPresets.UiAgentPresetService,
          uiSelection.UiModelSelectionService,
        ]);
        await client.ready();
        const sessionManager = server.get(sessions.SessionManager);
        const ui = client.get(uiSessions.UiSessionManagerService);
        const models = client.get(uiSelection.UiModelSelectionService);
        const create = async (preset: InstanceType<typeof presets.AgentPreset>) => {
          const id = brand<SessionId>(crypto.randomUUID());
          const record = server.get(digest.SessionDigestStore).get(id);
          record.set(presets.sessionPresetField, preset);
          await sessionManager.create({ id, draft: true });
          const scope = sessionManager.sessions.get(id)!.scope;
          await scope.ready();
          await expect.poll(() => ui.sessions.value.some((item) => item.id === id)).toBe(true);
          const picker = models.forSession(id);
          await picker.ensureModels();
          return { id, record, scope, picker };
        };
        const first = await create(acp);
        expect(first.scope.get(selection.ModelSelectionService).models.map((m) => m.id)).toEqual([
          "acp-sonnet",
          "acp-opus",
        ]);
        await expect
          .poll(() => first.picker.models.value.map((m) => m.id))
          .toEqual(["acp-sonnet", "acp-opus"]);
        expect(first.picker.selectedModel.value?.id).toBe("acp-sonnet");
        first.picker.model.value = first.picker.models.value[1]!.id;
        await expect.poll(() => first.record.get(selection.sessionModelIdField)).toBe("acp-opus");
        await expect.poll(() => first.picker.selectedModel.value?.id).toBe("acp-opus");

        const other = await create(normal);
        await expect
          .poll(() => other.picker.models.value.map((m) => m.id))
          .toEqual(["llm-default"]);
        expect(other.picker.selectedModel.value?.id).toBe("llm-default");

        await ui.undraft(first.id);
        await first.scope.ready();
        const { Context } = await load<typeof import("../../packages/context/src/index.ts")>(
          "/packages/context/src/index.ts",
        );
        first.scope
          .get(Context)
          .pending.push(
            llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "hi" })] }),
          );
        await expect.poll(() => requests).toEqual(["acp-opus"]);
        expect(first.record.get(selection.sessionModelIdField)).toBe("acp-opus");

        const second = await create(acp);
        await expect.poll(() => second.picker.selectedModel.value?.id).toBe("acp-opus");
        await expect
          .poll(() => second.scope.get(selection.ModelSelectionService).model?.id)
          .toBe("acp-opus");
        const switching = await create(acp);
        await expect.poll(() => switching.picker.selectedModel.value?.id).toBe("acp-opus");
        switching.record.set(presets.sessionPresetField, normal);
        expect(switching.record.get(presets.sessionPresetField)?.id).toBe(normal.id);
        expect(switching.record.get(selection.sessionModelIdField)).toBeUndefined();
        await expect.poll(() => switching.picker.selectedModel.value?.id).toBe("llm-default");

        acpModels.value = [...acpModels.value, { id: "acp-haiku" }];
        expect(second.scope.get(selection.ModelSelectionService).models).toHaveLength(3);
        await expect
          .poll(() => second.picker.models.value.map((m) => m.id))
          .toEqual(["acp-opus", "acp-sonnet", "acp-haiku"]);
        expect(first.picker.selectedModel.value?.id).toBe("acp-opus");
      } finally {
        client.dispose();
        server.dispose();
      }
    } finally {
      vi.unstubAllEnvs();
      await modules.close();
    }
  }, 30000);
});
