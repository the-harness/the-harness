import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AgentPresetId } from "../../packages/agent-preset/src/types.ts";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { createOwnerMeta } from "../helpers/access.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";

async function createTestHarness() {
  const modules = await createHarnessModules({
    aliases: [
      { find: /^reactivity$/, replacement: resolve(process.cwd(), "apps/web/src/reactivity.ts") },
    ],
  });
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
    workspacesMod,
    fsMod,
    identityMod,
    chatManagerMod,
    chatWorkbenchMod,
    slashUiMod,
    notificationsMod,
    storageMod,
    tabsMod,
    kimiGoalMod,
    kimiSwarmMod,
    dshGoalMod,
    chatQueueMod,
    chatTranscriptMod,
    composerUiMod,
    llmMod,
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
    modules.load<typeof import("../../packages/workspace-catalog/src/index.ts")>("/packages/workspace-catalog/src/index.ts"),
    modules.load<typeof import("../../packages/fs/src/index.ts")>("/packages/fs/src/index.ts"),
    modules.load<typeof import("../../packages/harness-identity/src/index.ts")>("/packages/harness-identity/src/index.ts"),
    modules.load<typeof import("../../packages/ui-chat-manager/src/index.ts")>("/packages/ui-chat-manager/src/index.ts"),
    modules.load<typeof import("../../packages/ui-chat-workbench/src/workbench.ts")>("/packages/ui-chat-workbench/src/workbench.ts"),
    modules.load<typeof import("../../packages/slash-commands/src/ui/index.ts")>("/packages/slash-commands/src/ui/index.ts"),
    modules.load<typeof import("../../packages/ui-notifications/src/index.ts")>("/packages/ui-notifications/src/index.ts"),
    modules.load<typeof import("../../packages/ui-storage/src/index.ts")>("/packages/ui-storage/src/index.ts"),
    modules.load<typeof import("../../packages/ui-tabs/src/index.ts")>("/packages/ui-tabs/src/index.ts"),
    modules.load<typeof import("../../packages/kimi-goal/src/index.ts")>("/packages/kimi-goal/src/index.ts"),
    modules.load<typeof import("../../packages/kimi-swarm/src/index.ts")>("/packages/kimi-swarm/src/index.ts"),
    modules.load<typeof import("../../packages/dsh-goal/src/index.ts")>("/packages/dsh-goal/src/index.ts"),
    modules.load<typeof import("../../packages/chat-queue/src/index.ts")>("/packages/chat-queue/src/index.ts"),
    modules.load<typeof import("../../packages/chat-transcript/src/index.ts")>("/packages/chat-transcript/src/index.ts"),
    modules.load<typeof import("../../packages/chat-composer/src/ui/index.ts")>("/packages/chat-composer/src/ui/index.ts"),
    modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
  ]);

  const workDir = mkdtempSync(join(tmpdir(), "slash-cmd-results-e2e-"));
  const serverRoot = web.createServerScope({ mockLlm: true });
  await serverRoot.ready();
  const selfId = serverRoot.get(identityMod.HarnessIdentityService).id;
  const workspace = {
    id: "ws-slash-cmd-results" as never,
    name: "Slash Command Results Test",
    executors: [{ folders: [fsMod.OsFsPath.create({ harnessId: selfId, path: workDir })] }],
  };
  serverRoot.get(workspacesMod.WorkspaceCatalog).host.items.push(workspace);

  const clientRoot = di.Scope.createRoot({ id: "web-test" });
  clientRoot.provideAll([
    [
      transportMod.TransportClient,
      di.createDescriptor(directMod.DirectTransportClient, serverRoot.get(transportMod.ServerTransport), ownerMeta),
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
  ]);
  clientRoot.setup(() => {
    chatWorkbenchMod.useCoreChatServices();
    chatWorkbenchMod.useChatSlashCommands();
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
    return id;
  };

  return {
    serverRoot,
    clientRoot,
    createSession,
    mods: {
      sessionsMod,
      chatManagerMod,
      slashUiMod,
      notificationsMod,
      kimiGoalMod,
      kimiSwarmMod,
      dshGoalMod,
      chatQueueMod,
      chatTranscriptMod,
      composerUiMod,
      llmMod,
    },
    dispose: async () => {
      clientRoot.dispose();
      serverRoot.dispose();
      await modules.close();
      rmSync(workDir, { recursive: true, force: true });
    },
  };
}

describe("backend slash command results and pre-send validation", () => {
  let env: Awaited<ReturnType<typeof createTestHarness>>;

  beforeAll(async () => {
    vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
    vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
    vi.stubEnv("HARNESS_MOCK_LLM", "1");
    env = await createTestHarness();
  }, 30_000);

  afterAll(async () => {
    await env?.dispose();
    vi.unstubAllEnvs();
  });

  it("executes DSH /goal through backend SlashCommandRegistry, submitting the objective via ChatQueueService and emitting NoticeMessage in transcript", async () => {
    const dshId = await env.createSession("sess-dsh-goal-exec", "dsh");
    const chatManager = env.clientRoot.get(env.mods.chatManagerMod.UiChatManagerService);
    const dshScope = chatManager.scope(dshId);
    await dshScope.ready();
    const dshSlash = dshScope.get(env.mods.slashUiMod.UiSlashCommandsService);

    await expect.poll(() => dshSlash.commands.value.some((c) => c.name === "goal")).toBe(true);

    const serverSession = env.serverRoot.get(env.mods.sessionsMod.SessionManager).sessions.get(dshId)!.scope;
    const dshGoal = serverSession.get(env.mods.dshGoalMod.DshGoalService);
    const transcript = serverSession.get(env.mods.chatTranscriptMod.ChatTranscriptService);
    const queue = serverSession.get(env.mods.chatQueueMod.ChatQueueService);
    const submittedTexts: string[] = [];
    queue.submit = async ({ message }) => {
      if (message) submittedTexts.push(env.mods.llmMod.extractText(message.content));
      return true;
    };

    const transcriptTexts = async () => {
      const page = await transcript.loadMessages({ limit: 50 });
      return page.entries
        .filter((e) => (e.message as { text?: string }).text !== undefined)
        .map((e) => (e.message as { text: string }).text);
    };

    expect(await dshSlash.execute("goal", "Ship the release")).toBe(true);
    expect(dshGoal.state.value?.goal.objective).toBe("Ship the release");
    expect(dshGoal.state.value?.goal.phase).toBe("active");
    expect(submittedTexts).toEqual(["Ship the release"]);

    expect(await dshSlash.execute("goal", "pause")).toBe(true);
    expect(dshGoal.state.value?.goal.phase).toBe("paused");
    expect(await transcriptTexts()).toContain("Goal paused");

    expect(await dshSlash.execute("goal", "resume")).toBe(true);
    expect(dshGoal.state.value?.goal.phase).toBe("active");
    expect(await transcriptTexts()).toContain("Goal resumed");

    expect(await dshSlash.execute("goal", "status")).toBe(true);
    expect(await transcriptTexts()).toContain("Goal (active): Ship the release");
  }, 30_000);

  it("executes Kimi /goal, /swarm, and /tower via backend SlashCommandRegistry, ChatQueueService, and NoticeMessage", async () => {
    const kimiId = await env.createSession("sess-kimi-slash-exec", "kimi-coding-agent");
    const chatManager = env.clientRoot.get(env.mods.chatManagerMod.UiChatManagerService);
    const kimiScope = chatManager.scope(kimiId);
    await kimiScope.ready();
    const kimiSlash = kimiScope.get(env.mods.slashUiMod.UiSlashCommandsService);

    await expect
      .poll(() => kimiSlash.commands.value.map((c) => c.name))
      .toEqual(expect.arrayContaining(["goal", "swarm", "tower"]));

    const serverSession = env.serverRoot.get(env.mods.sessionsMod.SessionManager).sessions.get(kimiId)!.scope;
    const kimiGoal = serverSession.get(env.mods.kimiGoalMod.KimiGoalService);
    const kimiSwarm = serverSession.get(env.mods.kimiSwarmMod.KimiSwarmService);
    const transcript = serverSession.get(env.mods.chatTranscriptMod.ChatTranscriptService);
    const queue = serverSession.get(env.mods.chatQueueMod.ChatQueueService);
    const submittedTexts: string[] = [];
    queue.submit = async ({ message }) => {
      if (message) submittedTexts.push(env.mods.llmMod.extractText(message.content));
      return true;
    };

    const transcriptTexts = async () => {
      const page = await transcript.loadMessages({ limit: 50 });
      return page.entries
        .filter((e) => (e.message as { text?: string }).text !== undefined)
        .map((e) => (e.message as { text: string }).text);
    };

    expect(await kimiSlash.execute("swarm", "on")).toBe(true);
    expect(kimiSwarm.isActive.value).toBe(true);
    expect(await transcriptTexts()).toContain("Swarm mode activated");

    expect(await kimiSlash.execute("swarm", "off")).toBe(true);
    expect(kimiSwarm.isActive.value).toBe(false);
    expect(await transcriptTexts()).toContain("Swarm mode deactivated");

    expect(await kimiSlash.execute("goal", "pause")).toBe(true);
    expect(await transcriptTexts()).toContain("No active goal.");

    expect(await kimiSlash.execute("goal", "Build the widget")).toBe(true);
    expect(kimiGoal.goal?.objective).toBe("Build the widget");
    expect(kimiGoal.goal?.status).toBe("active");
    expect(submittedTexts).toContain("Build the widget");

    expect(await kimiSlash.execute("goal", "pause")).toBe(true);
    expect(kimiGoal.goal?.status).toBe("paused");
    expect(await transcriptTexts()).toContain("Goal paused");

    expect(await kimiSlash.execute("goal", "cancel")).toBe(true);
    expect(kimiGoal.goal?.status).toBe("cancelled");
    expect(await transcriptTexts()).toContain("Goal cancelled");

    expect(await kimiSlash.execute("tower", "status")).toBe(true);
    expect(submittedTexts).toContain("Show the current tower status using TowerStatus.");
  }, 30_000);

  it("blocks sending slash commands without mutating backend state when ChatQueueService validateSubmit rejects", async () => {
    const kimiId = await env.createSession("sess-kimi-send-blocked", "kimi-coding-agent");
    const chatManager = env.clientRoot.get(env.mods.chatManagerMod.UiChatManagerService);
    const kimiScope = chatManager.scope(kimiId);
    await kimiScope.ready();
    const kimiSlash = kimiScope.get(env.mods.slashUiMod.UiSlashCommandsService);

    await expect
      .poll(() => kimiSlash.commands.value.map((c) => c.name))
      .toEqual(expect.arrayContaining(["goal", "swarm", "tower"]));

    const serverSession = env.serverRoot.get(env.mods.sessionsMod.SessionManager).sessions.get(kimiId)!.scope;
    const kimiGoal = serverSession.get(env.mods.kimiGoalMod.KimiGoalService);
    const kimiSwarm = serverSession.get(env.mods.kimiSwarmMod.KimiSwarmService);
    const transcript = serverSession.get(env.mods.chatTranscriptMod.ChatTranscriptService);
    const queue = serverSession.get(env.mods.chatQueueMod.ChatQueueService);

    const transcriptTexts = async () => {
      const page = await transcript.loadMessages({ limit: 50 });
      return page.entries
        .filter((e) => (e.message as { text?: string }).text !== undefined)
        .map((e) => (e.message as { text: string }).text);
    };

    let blockedReason: string | undefined = "No model configured.";
    serverSession.run(() => {
      queue.hooks.validateSubmit.use((_, next) => {
        if (blockedReason) throw new Error(blockedReason);
        return next();
      });
    });

    await expect(kimiSlash.execute("goal", "Ship widget")).rejects.toThrow("No model configured.");
    expect(kimiGoal.goal).toBeNull();

    await expect(kimiSlash.execute("swarm", "Audit all packages")).rejects.toThrow("No model configured.");
    expect(kimiSwarm.isActive.value).toBe(false);

    await expect(kimiSlash.execute("tower", "status")).rejects.toThrow("No model configured.");

    expect(await kimiSlash.execute("goal", "status")).toBe(true);
    expect((await transcriptTexts()).some((t) => t.includes("No active goal"))).toBe(true);
    expect(await kimiSlash.execute("swarm", "on")).toBe(true);
    expect(kimiSwarm.isActive.value).toBe(true);
    expect(await kimiSlash.execute("swarm", "off")).toBe(true);
    expect(kimiSwarm.isActive.value).toBe(false);

    blockedReason = undefined;
    const submittedTexts: string[] = [];
    queue.submit = async ({ message }) => {
      if (message) submittedTexts.push(env.mods.llmMod.extractText(message.content));
      return true;
    };
    expect(await kimiSlash.execute("goal", "Ship widget")).toBe(true);
    expect(kimiGoal.goal?.objective).toBe("Ship widget");
    expect(submittedTexts).toEqual(["Ship widget"]);

    queue.submit = async () => {
      throw new Error("Session is unavailable.");
    };
    await expect(kimiSlash.execute("tower", "status")).rejects.toThrow("Session is unavailable.");
  }, 30_000);
});
