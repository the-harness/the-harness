import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AgentPresetId } from "../../packages/agent-preset/src/types.ts";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import { describe, expect, it, vi } from "vite-plus/test";
import { createOwnerMeta } from "../helpers/access.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";

const PRESET_SYNC_PREFIXES = [
  "stream:state-sync:codex-plan.",
  "stream:state-sync:dsh-plan.",
  "stream:state-sync:kimi-plan.",
  "stream:state-sync:kimi-goal.",
  "stream:state-sync:kimi-swarm.",
  "stream:state-sync:kimi-subagent.",
  "stream:state-sync:kimi-tower.",
];

describe("useAgentPresetChatSetup preset UI isolation", () => {
  it("isolates per-session preset UI services, StateSync routes, and slash commands across presets and draft switches", async () => {
    vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
    vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
    vi.stubEnv("HARNESS_MOCK_LLM", "1");

    const modules = await createHarnessModules({
      aliases: [
        { find: /^reactivity$/, replacement: resolve(process.cwd(), "apps/web/src/reactivity.ts") },
      ],
    });
    const workDir = mkdtempSync(join(tmpdir(), "preset-ui-isolation-e2e-"));
    const ownerMeta = await createOwnerMeta(modules.load);

    const [
      brandMod,
      di,
      web,
      transportMod,
      directMod,
      rpcMod,
      streamMod,
      stateSyncMod,
      sessionsMod,
      sessionsUiMod,
      digestMod,
      digestUiMod,
      titleUiMod,
      presetMod,
      presetUiMod,
      presetWbMod,
      workspacesMod,
      fsMod,
      identityMod,
      chatManagerMod,
      chatWorkbenchMod,
      slashUiMod,
      notificationsMod,
      storageMod,
      tabsMod,
      codexPlanWbMod,
      dshPlanUiMod,
      dshPlanWbMod,
      kimiPlanUiMod,
      kimiPlanWbMod,
      kimiGoalUiMod,
      kimiGoalWbMod,
      kimiSwarmUiMod,
      kimiSwarmWbMod,
      kimiTowerUiMod,
      kimiTowerWbMod,
    ] = await Promise.all([
      modules.load<typeof import("../../packages/brand/src/index.ts")>("/packages/brand/src/index.ts"),
      modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      modules.load<typeof import("../../apps/web/src/server/scope.ts")>("/apps/web/src/server/scope.ts"),
      modules.load<typeof import("../../packages/transport/src/index.ts")>("/packages/transport/src/index.ts"),
      modules.load<typeof import("../../packages/transport-direct/src/index.ts")>("/packages/transport-direct/src/index.ts"),
      modules.load<typeof import("../../packages/rpc/src/index.ts")>("/packages/rpc/src/index.ts"),
      modules.load<typeof import("../../packages/stream/src/index.ts")>("/packages/stream/src/index.ts"),
      modules.load<typeof import("../../packages/state-sync/src/index.ts")>("/packages/state-sync/src/index.ts"),
      modules.load<typeof import("../../packages/session-manager/src/index.ts")>("/packages/session-manager/src/index.ts"),
      modules.load<typeof import("../../packages/session-manager/src/ui/index.ts")>("/packages/session-manager/src/ui/index.ts"),
      modules.load<typeof import("../../packages/session-digest/src/index.ts")>("/packages/session-digest/src/index.ts"),
      modules.load<typeof import("../../packages/session-digest/src/ui.ts")>("/packages/session-digest/src/ui.ts"),
      modules.load<typeof import("../../packages/session-title/src/ui.ts")>("/packages/session-title/src/ui.ts"),
      modules.load<typeof import("../../packages/agent-preset/src/index.ts")>("/packages/agent-preset/src/index.ts"),
      modules.load<typeof import("../../packages/agent-preset/src/ui/index.ts")>("/packages/agent-preset/src/ui/index.ts"),
      modules.load<typeof import("../../packages/agent-preset/src/ui/workbench.ts")>("/packages/agent-preset/src/ui/workbench.ts"),
      modules.load<typeof import("../../packages/workspace-catalog/src/index.ts")>("/packages/workspace-catalog/src/index.ts"),
      modules.load<typeof import("../../packages/fs/src/index.ts")>("/packages/fs/src/index.ts"),
      modules.load<typeof import("../../packages/harness-identity/src/index.ts")>("/packages/harness-identity/src/index.ts"),
      modules.load<typeof import("../../packages/ui-chat-manager/src/index.ts")>("/packages/ui-chat-manager/src/index.ts"),
      modules.load<typeof import("../../packages/ui-chat-workbench/src/workbench.ts")>("/packages/ui-chat-workbench/src/workbench.ts"),
      modules.load<typeof import("../../packages/slash-commands/src/ui/index.ts")>("/packages/slash-commands/src/ui/index.ts"),
      modules.load<typeof import("../../packages/ui-notifications/src/index.ts")>("/packages/ui-notifications/src/index.ts"),
      modules.load<typeof import("../../packages/ui-storage/src/index.ts")>("/packages/ui-storage/src/index.ts"),
      modules.load<typeof import("../../packages/ui-tabs/src/index.ts")>("/packages/ui-tabs/src/index.ts"),
      modules.load<typeof import("../../packages/codex-plan/src/ui/workbench.ts")>("/packages/codex-plan/src/ui/workbench.ts"),
      modules.load<typeof import("../../packages/dsh-plan/src/ui/index.ts")>("/packages/dsh-plan/src/ui/index.ts"),
      modules.load<typeof import("../../packages/dsh-plan/src/ui/workbench.ts")>("/packages/dsh-plan/src/ui/workbench.ts"),
      modules.load<typeof import("../../packages/kimi-plan/src/ui/index.ts")>("/packages/kimi-plan/src/ui/index.ts"),
      modules.load<typeof import("../../packages/kimi-plan/src/ui/workbench.ts")>("/packages/kimi-plan/src/ui/workbench.ts"),
      modules.load<typeof import("../../packages/kimi-goal/src/ui/index.ts")>("/packages/kimi-goal/src/ui/index.ts"),
      modules.load<typeof import("../../packages/kimi-goal/src/ui/workbench.ts")>("/packages/kimi-goal/src/ui/workbench.ts"),
      modules.load<typeof import("../../packages/kimi-swarm/src/ui/index.ts")>("/packages/kimi-swarm/src/ui/index.ts"),
      modules.load<typeof import("../../packages/kimi-swarm/src/ui/workbench.ts")>("/packages/kimi-swarm/src/ui/workbench.ts"),
      modules.load<typeof import("../../packages/kimi-tower/src/ui/index.ts")>("/packages/kimi-tower/src/ui/index.ts"),
      modules.load<typeof import("../../packages/kimi-tower/src/ui/workbench.ts")>("/packages/kimi-tower/src/ui/workbench.ts"),
    ]);

    const serverRoot = web.createServerScope({ mockLlm: true });
    await serverRoot.ready();
    const selfId = serverRoot.get(identityMod.HarnessIdentityService).id;
    const workspace = {
      id: "ws-preset-ui-isolation" as never,
      name: "Preset UI Isolation Test",
      executors: [{ folders: [fsMod.OsFsPath.create({ harnessId: selfId, path: workDir })] }],
    };
    serverRoot.get(workspacesMod.WorkspaceCatalog).host.items.push(workspace);

    const subscribedRoutes: Array<{ readonly scope: readonly string[]; readonly route: string }> = [];
    class RecordingDirectTransport extends directMod.DirectTransportClient {
      override async *stream(route: string, options?: { readonly scope?: readonly string[] }) {
        subscribedRoutes.push({ scope: options?.scope ?? [], route });
        for await (const frame of super.stream(route, options as never)) {
          await new Promise((r) => setTimeout(r, 0));
          yield frame;
        }
      }
    }

    const clientRoot = di.Scope.createRoot({ id: "web-test" });
    clientRoot.provideAll([
      [
        transportMod.TransportClient,
        di.createDescriptor(RecordingDirectTransport, serverRoot.get(transportMod.ServerTransport), ownerMeta),
      ],
      rpcMod.RpcClientService,
      streamMod.StreamClientService,
      stateSyncMod.StateSyncClientService,
      notificationsMod.UiNotificationService,
      storageMod.UiStorageService,
      tabsMod.UiTabsService,
      sessionsUiMod.UiSessionManagerService,
      digestUiMod.UiSessionDigestService,
      titleUiMod.UiSessionTitleService,
      presetUiMod.UiAgentPresetService,
      chatManagerMod.UiChatManagerService,
      kimiSwarmUiMod.UiKimiSwarmService,
    ]);
    clientRoot.setup(() => {
      chatWorkbenchMod.useCoreChatServices();
      chatWorkbenchMod.useChatSlashCommands();
      presetWbMod.useAgentPresetChatSetup("codex", () => codexPlanWbMod.useCodexPlanComposerSlot(), {
        requireActive: true,
      });
      presetWbMod.useAgentPresetChatSetup("dsh", () => dshPlanWbMod.useDshPlanComposerSlot(), {
        requireActive: true,
      });
      presetWbMod.useAgentPresetChatSetup("kimi-coding-agent", ({ sessionId }) => {
        kimiGoalWbMod.useKimiGoalComposerSlot();
        kimiSwarmWbMod.useKimiSwarmComposerSlot(sessionId);
        kimiTowerWbMod.useKimiTowerComposerSlot();
      });
      presetWbMod.useAgentPresetChatSetup(
        "kimi-coding-agent",
        () => kimiPlanWbMod.useKimiPlanComposerSlot(),
        { requireActive: true },
      );
    });
    await clientRoot.ready();

    const createSession = async (idStr: string, presetId: string, draft = false): Promise<SessionId> => {
      const id = brandMod.brand<SessionId>(idStr);
      const preset = serverRoot
        .get(presetMod.AgentPresetRegistry)
        .presets.get(brandMod.brand<AgentPresetId>(presetId));
      if (!preset) throw new Error(`Missing preset: ${presetId}`);
      const digestStore = serverRoot.get(digestMod.SessionDigestStore);
      digestStore.initSession(id, workspace.id);
      digestStore.get(id).set(presetMod.sessionPresetField, preset);
      await serverRoot.get(sessionsMod.SessionManager).create({ id, draft });
      await serverRoot.get(sessionsMod.SessionManager).sessions.get(id)!.scope.ready();
      await expect
        .poll(() => clientRoot.get(sessionsUiMod.UiSessionManagerService).sessions.value.some((s) => s.id === id))
        .toBe(true);
      await expect
        .poll(() => clientRoot.get(presetUiMod.UiAgentPresetService).forSession(id).selectedPreset.value?.id)
        .toBe(presetId);
      return id;
    };

    const presetRoutesFor = (id: SessionId) =>
      subscribedRoutes
        .filter((entry) => entry.scope.includes(id) && PRESET_SYNC_PREFIXES.some((p) => entry.route.startsWith(p)))
        .map((entry) => entry.route);

    try {
      const chatManager = clientRoot.get(chatManagerMod.UiChatManagerService);
      const { UiKimiGoalService } = kimiGoalUiMod;
      const { UiKimiSwarmSessionService } = kimiSwarmUiMod;
      const { UiKimiTowerService } = kimiTowerUiMod;
      const { UiKimiPlanService } = kimiPlanUiMod;
      const { UiDshPlanService } = dshPlanUiMod;

      // 1. Pi session mounts zero preset UI services and zero Kimi commands.
      const piId = await createSession("sess-pi-isolated", "pi-coding-agent");
      const piScope = chatManager.scope(piId);
      await piScope.ready();
      const piSlash = piScope.get(slashUiMod.UiSlashCommandsService);
      await new Promise((r) => setTimeout(r, 50));

      expect(piScope.getOptional(UiKimiGoalService)).toBeUndefined();
      expect(piScope.getOptional(UiKimiSwarmSessionService)).toBeUndefined();
      expect(piScope.getOptional(UiKimiTowerService)).toBeUndefined();
      expect(piScope.getOptional(UiDshPlanService)).toBeUndefined();
      expect(presetRoutesFor(piId)).toEqual([]);
      expect(piSlash.commands.value.map((c) => c.name)).not.toContain("goal");
      expect(piSlash.commands.value.map((c) => c.name)).not.toContain("swarm");
      expect(piSlash.commands.value.map((c) => c.name)).not.toContain("tasks");
      expect(piSlash.commands.value.map((c) => c.name)).not.toContain("tower");

      // 2. DSH session mounts only DshPlan StateSync and exposes DSH commands without Kimi commands.
      const dshId = await createSession("sess-dsh-isolated", "dsh");
      const dshScope = chatManager.scope(dshId);
      await dshScope.ready();
      const dshSlash = dshScope.get(slashUiMod.UiSlashCommandsService);
      await expect
        .poll(() => dshSlash.commands.value.map((c) => c.name))
        .toEqual(expect.arrayContaining(["goal", "plan", "team", "compact"]));

      const dshPlanInstance = dshScope.getOptional(UiDshPlanService);
      expect(dshPlanInstance).toBeDefined();
      expect(dshScope.getOptional(UiKimiGoalService)).toBeUndefined();
      expect(dshScope.getOptional(UiKimiSwarmSessionService)).toBeUndefined();
      expect(dshScope.getOptional(UiKimiTowerService)).toBeUndefined();
      expect(presetRoutesFor(dshId)).toEqual(["stream:state-sync:dsh-plan.active"]);
      expect(dshSlash.commands.value.map((c) => c.name)).not.toContain("swarm");
      expect(dshSlash.commands.value.map((c) => c.name)).not.toContain("tasks");
      expect(dshSlash.commands.value.map((c) => c.name)).not.toContain("tower");

      // 3. Draft session dynamically mounts Kimi prepare-stage services (not requireActive Plan) and cleans up on switch.
      const draftId = await createSession("sess-draft-switch", "pi-coding-agent", true);
      const draftScope = chatManager.scope(draftId);
      await draftScope.ready();
      const draftSlash = draftScope.get(slashUiMod.UiSlashCommandsService);
      const presetSelection = clientRoot.get(presetUiMod.UiAgentPresetService).forSession(draftId);

      expect(draftScope.getOptional(UiKimiGoalService)).toBeUndefined();
      expect(draftScope.getOptional(UiKimiPlanService)).toBeUndefined();

      presetSelection.preset.value = "kimi-coding-agent";
      await expect.poll(() => draftScope.getOptional(UiKimiGoalService)).toBeDefined();
      await expect.poll(() => draftScope.getOptional(UiKimiSwarmSessionService)).toBeDefined();
      await expect.poll(() => draftScope.getOptional(UiKimiTowerService)).toBeDefined();
      expect(draftScope.getOptional(UiKimiPlanService)).toBeUndefined();
      await expect
        .poll(() => draftSlash.commands.value.map((c) => c.name))
        .toEqual(expect.arrayContaining(["goal", "swarm", "tasks", "tower"]));

      presetSelection.preset.value = "dsh";
      await expect.poll(() => draftScope.getOptional(UiKimiGoalService)).toBeUndefined();
      await expect.poll(() => draftScope.getOptional(UiKimiSwarmSessionService)).toBeUndefined();
      await expect.poll(() => draftScope.getOptional(UiKimiTowerService)).toBeUndefined();
      await expect.poll(() => draftSlash.commands.value.map((c) => c.name)).not.toContain("tasks");
      expect(draftScope.getOptional(UiDshPlanService)).toBeUndefined();
      // Creating/updating other sessions must not tear down existing requireActive preset services.
      expect(dshScope.getOptional(UiDshPlanService)).toBe(dshPlanInstance);
    } finally {
      clientRoot.dispose();
      serverRoot.dispose();
      await modules.close();
      rmSync(workDir, { recursive: true, force: true });
      vi.unstubAllEnvs();
    }
  }, 30_000);
});
