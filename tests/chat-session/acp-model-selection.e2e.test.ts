import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import type { Transport } from "../../packages/transport/src/index.ts";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";
import { serverCalls, type ServerCaller } from "../helpers/server-calls.ts";

let harness: HarnessModules;
let modules: Record<string, any>;
let dir: string;
let MemoryTransport: new (
  request: ServerCaller["request"],
  openStream: ServerCaller["openStream"],
) => Transport;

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
      sessions: "/packages/session-manager/src/index.ts",
      sessionsHandlers: "/packages/session-manager/src/handlers.ts",
      sessionList: "/packages/session-catalog/src/index.ts",
      workspaces: "/packages/workspace-catalog/src/index.ts",
      images: "/packages/image-storage/src/index.ts",
      sqlite: "/packages/sqlite/src/index.ts",
      linkedTree: "/packages/linked-tree/src/index.ts",
      chat: "/packages/chat-session/src/index.ts",
      chatHandlers: "/packages/chat-session/src/handlers.ts",
      chatUi: "/packages/chat-session/src/ui/index.ts",
      chatContract: "/packages/chat-session/src/contract.ts",
      mcp: "/packages/mcp/src/index.ts",
      digest: "/packages/session-digest/src/index.ts",
      status: "/packages/session-status/src/index.ts",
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
  MemoryTransport = class extends transport.Transport {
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
      sessionList,
      workspaces,
      images,
      sqlite,
      chat,
      chatHandlers,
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

    const serverScope = di.createRootScope();
    serverScope.provideAll([
      di.createDescriptor(sqlite.SqliteService, { path: join(dir, "chat.db") }),
      [transport.ServerTransport, transport.RootServerTransport],
      llm.LlmService,
      providers.ModelProviderManager,
      presets.AgentPresetRegistry,
      sessions.SessionManager,
      sessionList.SessionCatalog,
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
      chat.useChatSessions();
      modules.sessionsHandlers.useSessionsHandlers();
      chatHandlers.useChatHandlers();
    });

    const providerScope = serverScope.get(providers.ModelProviderManager).create({ id: "mock" });
    providerScope.provide(
      llm.LlmProvider,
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
        const catalog = serverScope.get(sessionList.SessionCatalog);
        const loop = di.inject((awaitLoopModule().AgentLoop));
        loop.hooks.run.use(async () => {
          acpRuns.push({ modelId: catalog.get(context.id)?.modelId });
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
    const catalog = serverScope.get(sessionList.SessionCatalog);
    const acpDraft = catalog.create({
      workspaceId,
      presetId: "acp-test",
      draft: true,
    });

    const storageMap = new Map<string, string>();
    const fakeStorage = {
      getItem: (k: string) => storageMap.get(k) ?? null,
      setItem: (k: string, v: string) => void storageMap.set(k, v),
      removeItem: (k: string) => void storageMap.delete(k),
    };
    (globalThis as Record<string, unknown>).localStorage = fakeStorage;

    const clientScope = di.createRootScope();
    clientScope.provideAll([
      [transport.Transport, di.createDescriptor(MemoryTransport, rootTransport, [])],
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
      await clientScope.get(presetsUi.UiAgentPresetService).refreshPresets();
      await flushMicrotasks();

      // 1. ACP session lists ACP models, NOT LLM models, and defaults to acp-sonnet
      expect(acpSel.models.value.map((m: { id: string }) => m.id)).toEqual([
        "acp-sonnet",
        "acp-opus",
      ]);
      expect(acpSel.selectedModel.value?.id).toBe("acp-sonnet");

      // 2. Select acp-opus on ACP session
      acpSel.model.value = "acp-opus";
      await flushMicrotasks();
      expect(catalog.get(acpDraft.id)?.modelId).toBe("acp-opus");
      expect(acpSel.selectedModel.value?.id).toBe("acp-opus");

      // 3. Normal session still uses llm-default and was NOT clobbered by acp-opus
      const normalDraft = catalog.create({
        workspaceId,
        presetId: "normal",
        draft: true,
      });
      const normalSel = modelSel.forSession(normalDraft.id);
      await normalSel.ensureModels();
      expect(normalSel.models.value.map((m: { id: string }) => m.id)).toEqual(["llm-default"]);
      expect(normalSel.selectedModel.value?.id).toBe("llm-default");

      // 4. Starting a run via UiChatService on ACP session sends acp-opus (NOT llm-default)
      const sessionUiScope = clientScope.createChild({ id: `ui:${acpDraft.id}` });
      sessionUiScope.provide(
        transport.Transport,
        transport.scopedTransport(acpDraft.id, clientScope.get(transport.Transport)),
      );
      sessionUiScope.provide(rpc.RpcClientService, di.createDescriptor(rpc.RpcClientService));
      sessionUiScope.provide(
        stateSync.StateSyncClientService,
        di.createDescriptor(stateSync.StateSyncClientService),
      );
      sessionUiScope.provide(chatUi.UiChatService, di.createDescriptor(chatUi.UiChatService, acpDraft.id));
      const uiChat = sessionUiScope.get(chatUi.UiChatService);
      await uiChat.startRun();
      expect(catalog.get(acpDraft.id)?.modelId).toBe("acp-opus");

      // 5. A brand new ACP draft session remembers acp-opus from presetModels
      const acpDraft2 = catalog.create({
        workspaceId,
        presetId: "acp-test",
        draft: true,
      });
      for (let i = 0; i < 50 && !uiSess.sessions.value.some((s: { id: string }) => s.id === acpDraft2.id); i++) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      const acpSel2 = modelSel.forSession(acpDraft2.id);
      await acpSel2.ensureModels();
      expect(acpSel2.selectedModel.value?.id).toBe("acp-opus");

      // 6. Switching draft from ACP to normal clears previous modelId in SessionCatalog
      const switchingDraft = catalog.create({
        workspaceId,
        presetId: "acp-test",
        modelId: "acp-opus",
        draft: true,
      });
      const switchSession = serverScope.get(sessions.SessionManager).get(switchingDraft.id)!.get(chat.ChatSession);
      switchSession.configure({ presetId: "normal" });
      expect(catalog.get(switchingDraft.id)?.presetId).toBe("normal");
      expect(catalog.get(switchingDraft.id)?.modelId).toBeUndefined();

      // 7. Async probe completion updates session models via StateSync
      acpModels.value = [
        ...acpModels.value,
        { id: "acp-haiku", name: "ACP Haiku", provider: "acp-test" },
      ];
      expect(
        serverScope.get(sessions.SessionManager).get(acpDraft2.id)!.get(chat.ChatSession).models.value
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
