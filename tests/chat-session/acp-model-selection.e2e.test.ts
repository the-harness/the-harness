import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import type { TransportClient } from "../../packages/transport/src/index.ts";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";
import { serverCalls, type ServerCaller } from "../helpers/server-calls.ts";

let harness: HarnessModules;
let modules: Record<string, any>;
let dir: string;
let MemoryTransport: new (
  request: ServerCaller["request"],
  openStream: ServerCaller["openStream"],
) => TransportClient;

beforeAll(async () => {
  harness = await createHarnessModules();
  const entries = await Promise.all(
    Object.entries({
      di: "/packages/di/src/index.ts",
      llm: "/packages/llm/src/index.ts",
      providers: "/packages/model-provider/src/index.ts",
      mock: "/packages/mock-llm/src/index.ts",
      presets: "/packages/agent-preset/src/index.ts",
      presetsUi: "/packages/agent-preset/src/ui/index.ts",
      agentLoop: "/packages/agent-loop/src/index.ts",
      agentLoopSetups: "/packages/agent-loop/src/setups.ts",
      agentsMd: "/packages/agents-md/src/index.ts",
      sessions: "/packages/session-manager/src/index.ts",
      sessionsSetups: "/packages/session-manager/src/setups.ts",
      summarySetups: "/packages/session-digest/src/setups.ts",
      chatTypes: "/packages/session-digest/src/types.ts",
      chatControl: "/packages/chat-control/src/index.ts",
      chatControlSetups: "/packages/chat-control/src/setups.ts",
      chatTranscript: "/packages/chat-transcript/src/index.ts",
      chatTranscriptSetups: "/packages/chat-transcript/src/setups.ts",
      context: "/packages/context/src/index.ts",
      contextInjection: "/packages/context-injection/src/index.ts",
      contextInjectionSetups: "/packages/context-injection/src/setups.ts",
      contextSize: "/packages/context-size/src/index.ts",
      cwd: "/packages/cwd/src/index.ts",
      llmRetrySetups: "/packages/llm-retry/src/setups.ts",
      workspaces: "/packages/workspace-catalog/src/index.ts",
      images: "/packages/image-storage/src/index.ts",
      sqlite: "/packages/sqlite/src/index.ts",
      linkedTree: "/packages/linked-tree/src/index.ts",
      chat: "/packages/chat-control/src/index.ts",
      chatSetups: "/packages/chat-control/src/setups.ts",
      chatUi: "/packages/chat-control/src/ui.ts",
      chatContract: "/packages/chat-control/src/contract.ts",
      mcp: "/packages/mcp/src/index.ts",
      digest: "/packages/session-digest/src/index.ts",
      piCompaction: "/packages/pi-compaction/src/index.ts",
      skills: "/packages/skills/src/index.ts",
      slashCommands: "/packages/slash-commands/src/index.ts",
      status: "/packages/session-status/src/index.ts",
      statusSetups: "/packages/session-status/src/setups.ts",
      toolCall: "/packages/tool-call/src/index.ts",
      modelSelection: "/packages/model-selection/src/index.ts",
      modelSelectionUi: "/packages/model-selection/src/ui/index.ts",
      uiSessions: "/packages/ui-sessions/src/index.ts",
      uiStorage: "/packages/ui-storage/src/index.ts",
      rpc: "/packages/rpc/src/index.ts",
      stateSync: "/packages/state-sync/src/index.ts",
      stream: "/packages/stream/src/index.ts",
      transport: "/packages/transport/src/index.ts",
      userInteraction: "/packages/user-interaction/src/index.ts",
      reactivity: "/node_modules/reactivity/dist/index.js",
    }).map(async ([key, path]) => [key, await harness.load(path)] as const),
  );
  modules = Object.fromEntries(entries);
  dir = mkdtempSync(join(tmpdir(), "acp-model-selection-"));

  const { transport } = modules;
  MemoryTransport = class extends transport.TransportClient {
    private readonly routes: any;
    private readonly scopes: readonly string[];

    constructor(routes: any, scopes: readonly string[]) {
      super();
      this.routes = routes;
      this.scopes = scopes;
    }

    override call(rawPath: string, body?: unknown, signal?: AbortSignal) {
      const { scope, path } = transport.extractScopedPath([], rawPath);
      const payload = typeof body === "string" || body === undefined ? body : JSON.stringify(body);
      return this.routes.handleCall(
        scope.length > 0 ? scope : this.scopes,
        path.replace(/^\/rpc\//, ""),
        payload,
        signal ?? new AbortController().signal,
      ) as Promise<void>;
    }

    override stream(rawPath: string, body?: unknown, signal?: AbortSignal) {
      const { scope, path } = transport.extractScopedPath([], rawPath);
      const payload = typeof body === "string" || body === undefined ? body : JSON.stringify(body);
      return this.routes.handleStream(
        scope.length > 0 ? scope : this.scopes,
        path,
        payload,
        signal ?? new AbortController().signal,
      ) as AsyncIterable<string | Uint8Array>;
    }
  };
});

afterAll(async () => {
  await harness.close();
  rmSync(dir, { recursive: true, force: true });
});

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve();
  }
}

describe("ACP model selection and persistence", () => {
  it("isolates ACP models per preset, remembers selections across sessions, and does not overwrite on startRun", async () => {
    const {
      di,
      llm,
      providers,
      mock,
      presets,
      presetsUi,
      sessions,
      workspaces,
      images,
      sqlite,
      chat,
      chatUi,
      modelSelectionUi,
      uiSessions,
      uiStorage,
      rpc,
      stateSync,
      stream,
      transport,
      reactivity,
    } = modules;

    const = await harness.load<
      typeof import("../../packages/model-provider/src/index.ts")
    >("/packages/model-provider/src/index.ts");
    const serverScope = di.Scope.createRoot();
    serverScope.provideAll([
      di.createDescriptor(sqlite.SqliteService, { path: join(dir, "chat.db") }),
      [transport.ServerTransport, transport.RootServerTransport].ModelProviderManager,
      providers.ModelProviderManager,
      presets.AgentPresetRegistry,
      sessions.SessionManager,
      workspaces.WorkspaceCatalog,
      images.ImageStorageService,
      modules.linkedTree.LinkedTree,
      modules.mcp.McpService,
      modules.digest.SessionDigestStore,
      modules.status.SessionStatusHostService,
      rpc.RpcServerService,
      stateSync.StateSyncServerService,
      stream.StreamServerService,
    ]);
    serverScope.setup(() => {
      di.inject(sessions.SessionManager).hooks.setup.use(({ id }: { id: string }, next: () => void) => {
        const digestStore = di.optionalInject(modules.digest.SessionDigestStore);
        const wsCatalog = di.inject(workspaces.WorkspaceCatalog);
        const cwd = wsCatalog
          .resolve(digestStore?.digests.get(id)?.get(modules.chatTypes.sessionWorkspaceIdField))
          ?.folders[0]?.trim();
        di.useServices([
          di.createDescriptor(modules.cwd.CwdService, cwd || undefined),
          di.createDescriptor(modules.digest.SessionDigestService, { id }),
          modules.modelSelection.ModelSelectionService,
          modules.skills.SkillsService,
          modules.slashCommands.SlashCommandRegistry,
          modules.toolCall.ToolCallService,
          modules.chatControl.ChatControlService,
          modules.chatTranscript.ChatTranscriptService,
          modules.status.SessionStatusService,
        ]);
        next();
      });
      modules.chatSetups.useChatSessionPresetPrepareSetup();
      di.inject(sessions.SessionManager).hooks.setup.use(({ id }: { id: string }, next: () => void) => {
        di.useServices([chat.ChatControlService]);
        di.useSetup(() => {
          const sessionInfo = di.trackSetupDependency(() => di.inject(sessions.SessionManager).sessions.get(id));
          if (!sessionInfo || sessionInfo.draft) return;
          di.useServices([
            modules.context.Context,
            modules.contextSize.ContextSizeService,
            modules.piCompaction.PiCompactionService,
            modules.agentsMd.AgentsMdService,
            modules.agentLoop.AgentLoop,
            modules.contextInjection.ContextInjectionService,
          ]);
          modules.agentLoopSetups.useAgentLoop();
          modules.llmRetrySetups.useAgentLoopRetryOutputHook();
          modules.chatControlSetups.useChatControlRetryErrorHook();
          modules.chatControlSetups.useChatControlBatchHook();
          modules.chatControlSetups.useChatControlStreamChunkHook();
          modules.chatControlSetups.useChatControlOutputHook();
          modules.chatControlSetups.useChatControlErrorHook();
          modules.chatControlSetups.useChatControlRunWatch();
          modules.chatTranscriptSetups.useChatTranscriptPendingWatch();
          modules.chatTranscriptSetups.useChatTranscriptRunWatch();
          modules.chatTranscriptSetups.useChatTranscriptRunEndHook();
          modules.chatTranscriptSetups.useChatTranscriptRetryErrorHook();
          modules.chatTranscriptSetups.useChatTranscriptToolOutputHook();
          modules.chatTranscriptSetups.useChatTranscriptBatchHook();
          modules.chatTranscriptSetups.useChatTranscriptStreamChunkHook();
          modules.chatTranscriptSetups.useChatTranscriptOutputHook();
          modules.statusSetups.useSessionStatusHook();
          modules.contextInjectionSetups.useContextInjectionSeedHook();
          modules.contextInjectionSetups.useContextInjectionUpdateHook();
        });
        next();
      });
      modules.chatSetups.useChatSessionWorkspaceInstructionsSource();
      modules.chatSetups.useChatSessionAgentSetup();
      modules.chatSetups.useChatSessionPresetSetup();
      modules.sessionsSetups.useSessionsStateSyncHandlers();
      modules.sessionsSetups.useSessionsRpcHandlers();
      modules.sessionsSetups.useSessionTransportSetupHook();
      modules.summarySetups.useSessionDigestStateSyncHandlers();
      modules.summarySetups.useSessionDigestRpcHandlers();
      modules.summarySetups.useSessionDigestRemoveHook();
      modules.chatTranscriptSetups.useChatTranscriptRpcHandlers();
      modules.chatTranscriptSetups.useChatTranscriptStreamHandlers();
      modules.chatControlSetups.useChatControlStateSyncHandlers();
      modules.chatControlSetups.useChatControlRpcHandlers();
    });

    const providerScope = serverScope.get(providers.ModelProviderManager).createProviderScope("mock");
    providerScope.provide(.ModelProvider,
      di.createDescriptor(mock.ScriptedMockLlmProvider, {
        provider: "mock",
        models: [
          {
            id: "llm-default",
            name: "LLM Default",
            provider: "mock",
            contextWindow: 32_000,
            maxTokens: 4_096,
            supportsToolCalls: true,
            inputModalities: [],
          },
        ],
        turns: [],
      }),
    );

    const acpModels = reactivity.shallowRef([
      { id: "acp-sonnet", name: "ACP Sonnet", provider: "acp-test" },
      { id: "acp-opus", name: "ACP Opus", provider: "acp-test" },
    ]);
    const acpDefaultModelId = reactivity.shallowRef<string | undefined>("acp-sonnet");
    const acpRuns: Array<{ modelId?: string }> = [];

    class NormalPreset extends presets.AgentPreset {
      override setup(): void {}
    }
    class MockAcpPreset extends presets.AgentPreset {
      override readonly modelManaged = true;
      override get models() {
        return acpModels.value;
      }
      override get defaultModelId() {
        return acpDefaultModelId.value;
      }
      override setup(): void {
        const context = di.inject((awaitContextModule().Context));
        const sessionManager = serverScope.get(sessions.SessionManager);
        const loop = di.inject((awaitLoopModule().AgentLoop));
        loop.hooks.run.use(async () => {
          acpRuns.push({ modelId: sessionManager.sessions.get(context.id)?.modelId });
          return { messages: [], stopReason: "completed" };
        });
      }
    }

    const contextMod = await harness.load("/packages/context/src/index.ts");
    const loopMod = await harness.load("/packages/agent-loop/src/agentLoop.ts");
    function awaitContextModule() {
      return contextMod;
    }
    function awaitLoopModule() {
      return loopMod;
    }

    const registry = serverScope.get(presets.AgentPresetRegistry);
    serverScope.run(() => {
      registry.usePreset(NormalPreset.create({ id: "normal", name: "Normal" }));
      registry.usePreset(MockAcpPreset.create({ id: "acp-test", name: "ACP Test" }));
    });

    const rootTransport = serverScope.get(transport.ServerTransport);

    const workspaceId = "ws-1";
    const sessionManager = serverScope.get(sessions.SessionManager);
    const acpDraftId = crypto.randomUUID();
    serverScope.get(modules.digest.SessionDigestStore).get(acpDraftId).set(modules.presets.sessionPresetIdField, "acp-test");
    const acpDraft = sessionManager.sessions.get(await sessionManager.create({
      id: acpDraftId,
      draft: true,
    }))!;

    const storageMap = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => storageMap.get(k) ?? null,
      setItem: (k: string, v: string) => void storageMap.set(k, v),
      removeItem: (k: string) => void storageMap.delete(k),
    };
    (globalThis as Record<string, unknown>).localStorage = fakeStorage;

    const clientScope = di.Scope.createRoot();
    clientScope.provideAll([
      [transport.TransportClient, di.createDescriptor(MemoryTransport, rootTransport, [])],
      rpc.RpcClientService,
      stateSync.StateSyncClientService,
      stream.StreamClientService,
      uiStorage.UiStorageService,
      uiSessions.UiSessionsService,
      presetsUi.UiAgentPresetService,
      modelSelectionUi.UiModelSelectionService,
    ]);

    try {
      const uiSess = clientScope.get(uiSessions.UiSessionsService);
      for (let i = 0; i < 50 && !uiSess.sessions.value.some((s: { id: string }) => s.id === acpDraft.id); i++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      const modelSel = clientScope.get(modelSelectionUi.UiModelSelectionService);
      const acpSel = modelSel.forSession(acpDraft.id);
      await acpSel.ensureModels();
      await flushMicrotasks();

      expect(acpSel.models.value.map((m: { id: string }) => m.id)).toEqual([
        "acp-sonnet",
        "acp-opus",
      ]);
      expect(acpSel.selectedModel.value?.id).toBe("acp-sonnet");

      acpSel.model.value = "acp-opus";
      await flushMicrotasks();
      expect(sessionManager.sessions.get(acpDraft.id)?.modelId).toBe("acp-opus");
      expect(acpSel.selectedModel.value?.id).toBe("acp-opus");

      const normalDraftId = crypto.randomUUID();
      serverScope.get(modules.digest.SessionDigestStore).get(normalDraftId).set(modules.presets.sessionPresetIdField, "normal");
      const normalDraft = sessionManager.sessions.get(await sessionManager.create({
        id: normalDraftId,
          draft: true,
      }))!;
      const normalSel = modelSel.forSession(normalDraft.id);
      await normalSel.ensureModels();
      expect(normalSel.models.value.map((m: { id: string }) => m.id)).toEqual(["llm-default"]);
      expect(normalSel.selectedModel.value?.id).toBe("llm-default");

      const rootUiScope = clientScope.createChild({ id: `ui:${acpDraft.id}` });
      rootUiScope.provide(rpc.RpcClientService, di.createDescriptor(rpc.RpcClientService));
      rootUiScope.provide(chatUi.UiChatControlService, di.createDescriptor(chatUi.UiChatControlService));
      const uiChat = rootUiScope.get(chatUi.UiChatControlService);
      await uiChat.start(
        acpDraft.id,
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "hello" })] }),
      );
      expect(sessionManager.sessions.get(acpDraft.id)?.modelId).toBe("acp-opus");

      const acpDraft2Id = crypto.randomUUID();
      serverScope.get(modules.digest.SessionDigestStore).get(acpDraft2Id).set(modules.presets.sessionPresetIdField, "acp-test");
      const acpDraft2 = sessionManager.sessions.get(await sessionManager.create({
        id: acpDraft2Id,
          draft: true,
      }))!;
      for (let i = 0; i < 50 && !uiSess.sessions.value.some((s: { id: string }) => s.id === acpDraft2.id); i++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      const acpSel2 = modelSel.forSession(acpDraft2.id);
      await acpSel2.ensureModels();
      expect(acpSel2.selectedModel.value?.id).toBe("acp-sonnet");

      const switchingDraftId = crypto.randomUUID();
      const switchingDigest = serverScope.get(modules.digest.SessionDigestStore).get(switchingDraftId);
      switchingDigest.set(modules.presets.sessionPresetIdField, "acp-test");
      switchingDigest.set(modules.modelSelection.sessionModelIdField, "acp-opus");
      const switchingDraft = sessionManager.sessions.get(await sessionManager.create({
        id: switchingDraftId,
          draft: true,
      }))!;
      switchingDigest.set(modules.presets.sessionPresetIdField, "normal");
      expect(sessionManager.sessions.get(switchingDraft.id)?.presetId).toBe("normal");
      expect(sessionManager.sessions.get(switchingDraft.id)?.modelId).toBeUndefined();

      acpModels.value = [
        ...acpModels.value,
        { id: "acp-haiku", name: "ACP Haiku", provider: "acp-test" },
      ];
      expect(
        serverScope.get(sessions.SessionManager).sessions.get(acpDraft2.id)?.scope!.get(modules.modelSelection.ModelSelectionService).models
          .length,
      ).toBe(3);
      for (let i = 0; i < 50 && acpSel2.models.value.length < 3; i++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await acpSel2.ensureModels();
      expect(acpSel2.models.value.map((m: { id: string }) => m.id)).toEqual([
        "acp-sonnet",
        "acp-opus",
        "acp-haiku",
      ]);

      void uiSess;
      void acpRuns;
    } finally {
      clientScope.dispose();
      serverScope.dispose();
    }
  });
});
