import { resolve } from "node:path";
import { expect, it } from "vite-plus/test";
import { h } from "vue";
import { renderToString } from "vue/server-renderer";
import { createOwnerMeta } from "../helpers/access.ts";
import type { AgentPresetId } from "../../packages/agent-preset/src/types.ts";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import type { WorkspaceId } from "../../packages/workspace-catalog/src/types.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("syncs live getter metadata (name, description, icon) for custom subclass presets not in the global registry", async () => {
  const modules = await createHarnessModules({
    aliases: [{ find: /^reactivity$/, replacement: resolve("apps/web/src/reactivity.ts") }],
  });
  try {
    const ownerMeta = await createOwnerMeta((path) => modules.load(path));
    const [
      di,
      sqliteMod,
      accessMod,
      accessSetups,
      transportMod,
      rpcMod,
      stateSyncMod,
      sessionsMod,
      sessionsAccess,
      sessionsSetups,
      sessionsUi,
      digestMod,
      digestSetups,
      digestUi,
      presetMod,
      presetSetups,
      presetUi,
      lockedBadgeMod,
      uiDiMod,
      piMod,
      variantsMod,
      workspaceMod,
    ] = await Promise.all([
      modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      modules.load<typeof import("../../packages/sqlite/src/index.ts")>(
        "/packages/sqlite/src/index.ts",
      ),
      modules.load<typeof import("../../packages/access/src/index.ts")>(
        "/packages/access/src/index.ts",
      ),
      modules.load<typeof import("../../packages/access/src/setups.ts")>(
        "/packages/access/src/setups.ts",
      ),
      modules.load<typeof import("../../packages/transport/src/index.ts")>(
        "/packages/transport/src/index.ts",
      ),
      modules.load<typeof import("../../packages/rpc/src/index.ts")>("/packages/rpc/src/index.ts"),
      modules.load<typeof import("../../packages/state-sync/src/index.ts")>(
        "/packages/state-sync/src/index.ts",
      ),
      modules.load<typeof import("../../packages/session-manager/src/index.ts")>(
        "/packages/session-manager/src/index.ts",
      ),
      modules.load<typeof import("../../packages/session-manager/src/access.ts")>(
        "/packages/session-manager/src/access.ts",
      ),
      modules.load<typeof import("../../packages/session-manager/src/setups.ts")>(
        "/packages/session-manager/src/setups.ts",
      ),
      modules.load<typeof import("../../packages/session-manager/src/ui/index.ts")>(
        "/packages/session-manager/src/ui/index.ts",
      ),
      modules.load<typeof import("../../packages/session-digest/src/index.ts")>(
        "/packages/session-digest/src/index.ts",
      ),
      modules.load<typeof import("../../packages/session-digest/src/setups.ts")>(
        "/packages/session-digest/src/setups.ts",
      ),
      modules.load<typeof import("../../packages/session-digest/src/ui.ts")>(
        "/packages/session-digest/src/ui.ts",
      ),
      modules.load<typeof import("../../packages/agent-preset/src/index.ts")>(
        "/packages/agent-preset/src/index.ts",
      ),
      modules.load<typeof import("../../packages/agent-preset/src/setups.ts")>(
        "/packages/agent-preset/src/setups.ts",
      ),
      modules.load<typeof import("../../packages/agent-preset/src/ui/index.ts")>(
        "/packages/agent-preset/src/ui/index.ts",
      ),
      modules.load<{ default: unknown }>(
        "/packages/agent-preset/src/ui/AgentPresetLockedBadge.vue",
      ),
      modules.load<typeof import("../../packages/ui-di/src/index.ts")>("/packages/ui-di/src/index.ts"),
      modules.load<typeof import("../../packages/pi-coding-agent/src/preset.ts")>(
        "/packages/pi-coding-agent/src/preset.ts",
      ),
      modules.load<typeof import("../../packages/variants/src/index.ts")>(
        "/packages/variants/src/index.ts",
      ),
      modules.load<typeof import("../../packages/workspace-catalog/src/index.ts")>(
        "/packages/workspace-catalog/src/index.ts",
      ),
    ]);

    @variantsMod.variant("test:session-metadata:readonly-reviewer")
    class ReadonlyReviewerPreset extends piMod.PiCodingAgentPreset {
      override get id(): AgentPresetId {
        return "readonly-reviewer" as AgentPresetId;
      }

      override get name(): string {
        return "Read-Only Reviewer";
      }

      override get description(): string {
        return "Pi coding agent without write, edit, or bash tools";
      }
    }

    const piPreset = piMod.PiCodingAgentPreset.create();
    const reviewerPreset = ReadonlyReviewerPreset.create();

    // Confirm the bug precondition: prototype getters are not own properties and are dropped by serializeValue.
    const serialized = variantsMod.ExtensibleVariants.serialize(reviewerPreset);
    expect(serialized).not.toHaveProperty("id");
    expect(serialized).not.toHaveProperty("name");
    expect(serialized).not.toHaveProperty("description");
    expect(serialized).not.toHaveProperty("icon");

    const sessionId = "subagent-session-1" as SessionId;
    const server = di.Scope.createRoot({ id: "preset-metadata-server" });
    const client = di.Scope.createRoot({ id: "preset-metadata-client" });

    try {
      server.setup(() => {
        di.useServices([
          di.createDescriptor(sqliteMod.SqliteService, { path: ":memory:" }),
          accessMod.AccessPolicyService,
          transportMod.ServerTransport,
          rpcMod.RpcServerService,
          stateSyncMod.StateSyncServerService,
          workspaceMod.WorkspaceCatalog,
          presetMod.AgentPresetRegistry,
          digestMod.SessionDigestStore,
          sessionsMod.SessionManager,
        ]);
        accessSetups.useTransportAccessMiddleware();
        sessionsSetups.useSessionsStateSyncHandlers();
        sessionsSetups.useSessionTransportSetupHook();
        digestSetups.useSessionDigestStateSyncHandlers();
        // Only register the built-in Pi preset globally, matching per-session subagent presets.
        di.inject(presetMod.AgentPresetRegistry).usePreset(piPreset);
        presetSetups.useAgentPresetStateSyncHandlers();
        di.inject(sessionsMod.SessionManager).hooks.setup.use(({ id }, next) => {
          di.useServices([
            di.createDescriptor(
              accessMod.AccessScope,
              sessionsAccess.SessionAccessResource.create({ sessionId: id }),
            ),
            di.createDescriptor(digestMod.SessionDigestService, { id }),
          ]);
          next();
        });
        presetSetups.useAgentPresetSessionSetupHook();
      });
      await server.ready();

      const serverTransport = server.get(transportMod.ServerTransport);
      const digestStore = server.get(digestMod.SessionDigestStore);
      const sessionManager = server.get(sessionsMod.SessionManager);

      digestStore.initSession(sessionId, "default" as WorkspaceId);
      digestStore.get(sessionId).set(presetMod.sessionPresetField, reviewerPreset);
      await sessionManager.create({ id: sessionId });

      // Own properties must stay unset on the server instance so prototype getters remain live.
      const savedOnServer = digestStore.digests.get(sessionId)!.get(presetMod.sessionPresetField)!;
      expect(Object.hasOwn(savedOnServer, "name")).toBe(false);
      expect(Object.hasOwn(savedOnServer, "description")).toBe(false);
      expect(Object.hasOwn(savedOnServer, "icon")).toBe(false);

      class LocalLoopbackTransport extends transportMod.TransportClient {
        override async call(
          path: string,
          options: {
            readonly scope?: readonly string[];
            readonly body?: unknown;
            readonly signal?: AbortSignal;
          } = {},
        ) {
          return transportMod.dispatchServerCall(serverTransport, path, {
            scope: options.scope ?? [],
            body: options.body as never,
            signal: options.signal,
            meta: ownerMeta,
          });
        }

        override stream(
          path: string,
          options: {
            readonly scope?: readonly string[];
            readonly body?: unknown;
            readonly signal?: AbortSignal;
          } = {},
        ) {
          return transportMod.dispatchServerStream(serverTransport, path, {
            scope: options.scope ?? [],
            body: options.body as never,
            signal: options.signal,
            meta: ownerMeta,
          });
        }
      }

      client.provideAll([
        [transportMod.TransportClient, LocalLoopbackTransport],
        rpcMod.RpcClientService,
        stateSyncMod.StateSyncClientService,
        sessionsUi.UiSessionManagerService,
        digestUi.UiSessionDigestService,
        presetUi.UiAgentPresetService,
      ]);
      await client.ready();

      const uiPresets = client.get(presetUi.UiAgentPresetService);
      const selection = uiPresets.forSession(sessionId);

      await expect
        .poll(() => selection.selectedPreset.value, { timeout: 5_000 })
        .toEqual({
          id: "readonly-reviewer",
          name: "Read-Only Reviewer",
          description: "Pi coding agent without write, edit, or bash tools",
          icon: piPreset.icon,
        });

      expect(selection.isPresetLocked.value).toBe(true);
      // Session-only preset metadata must not leak into the global selectable preset list.
      expect(selection.presets.value.map((item) => item.id)).toEqual(["pi-coding-agent"]);
      expect(uiPresets.presets.value.map((item) => item.id)).toEqual(["pi-coding-agent"]);

      const badgeHtml = await renderToString(
        h(uiDiMod.ScopeProvider, { scope: client }, () =>
          h(lockedBadgeMod.default as never, { sessionId }),
        ),
      );
      expect(badgeHtml).toContain('aria-label="Agent preset: Read-Only Reviewer"');
      expect(badgeHtml).toContain(piPreset.icon.src);

      // Simulate a persisted fallback placeholder upgrading when its module loads.
      const fallbackRaw = {
        $variants: [
          "core:agent-preset:preset",
          "core:pi-coding-agent:preset",
          "test:session-metadata:late-reviewer",
        ],
      };
      const lateSessionId = "subagent-session-late" as SessionId;
      const fallbackInstance = presetMod.AgentPreset.deserialize(fallbackRaw);
      expect(presetMod.AgentPreset.isFallback(fallbackInstance)).toBe(true);

      digestStore.initSession(lateSessionId, "default" as WorkspaceId);
      digestStore.get(lateSessionId).set(presetMod.sessionPresetField, fallbackInstance);
      await sessionManager.create({ id: lateSessionId });

      const lateSelection = uiPresets.forSession(lateSessionId);
      await expect
        .poll(() => lateSelection.selectedPreset.value?.id, { timeout: 5_000 })
        .toBe("pi-coding-agent");

      @variantsMod.variant("test:session-metadata:late-reviewer")
      class LateReviewerPreset extends piMod.PiCodingAgentPreset {
        override get id(): AgentPresetId {
          return "late-reviewer" as AgentPresetId;
        }

        override get name(): string {
          return "Late Reviewer";
        }

        override get description(): string {
          return "Loaded after fallback deserialization";
        }
      }
      void LateReviewerPreset;

      await expect
        .poll(() => lateSelection.selectedPreset.value, { timeout: 5_000 })
        .toEqual({
          id: "late-reviewer",
          name: "Late Reviewer",
          description: "Loaded after fallback deserialization",
          icon: piPreset.icon,
        });
    } finally {
      client.dispose();
      const db = server.getOptional(sqliteMod.SqliteService);
      server.dispose();
      await db?.close();
    }
  } finally {
    await modules.close();
  }
}, 30_000);
