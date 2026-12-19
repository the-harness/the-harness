import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

let harness: HarnessModules;
let modules: Record<string, any>;
let dir: string;

beforeAll(async () => {
  harness = await createHarnessModules();
  const entries = await Promise.all(
    Object.entries({
      di: "/packages/di/src/index.ts",
      fs: "/packages/fs/src/index.ts",
      llm: "/packages/llm/src/index.ts",
      modelSelection: "/packages/model-selection/src/index.ts",
      webSearch: "/packages/web-search/src/index.ts",
      model: "/packages/model/src/index.ts",
      providers: "/packages/model-provider/src/index.ts",
      mock: "/packages/mock-llm/src/index.ts",
      presets: "/packages/agent-preset/src/index.ts",
      sessions: "/packages/session-manager/src/index.ts",
      workspaces: "/packages/workspace-catalog/src/index.ts",
      images: "/packages/image-storage/src/index.ts",
      sqlite: "/packages/sqlite/src/index.ts",
      linkedTree: "/packages/linked-tree/src/index.ts",
      chat: "/packages/chat-control/src/index.ts",
      presetSetups: "/packages/agent-preset/src/setups.ts",
      instructionsSetups: "/packages/session-instructions/src/setups.ts",
      instructions: "/packages/session-instructions/src/index.ts",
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
      agentsMd: "/packages/agents-md/src/index.ts",
      agentLoop: "/packages/agent-loop/src/index.ts",
      agentLoopSetups: "/packages/agent-loop/src/setups.ts",
      llmRetrySetups: "/packages/llm-retry/src/setups.ts",
      piCompaction: "/packages/pi-compaction/src/index.ts",
      skills: "/packages/skills/src/index.ts",
      slashCommands: "/packages/slash-commands/src/index.ts",
      toolCall: "/packages/tool-call/src/index.ts",
      mcp: "/packages/mcp/src/index.ts",
      digest: "/packages/session-digest/src/index.ts",
      status: "/packages/session-status/src/index.ts",
      statusSetups: "/packages/session-status/src/setups.ts",
      acpRuntime: "/packages/acp-runtime/src/index.ts",
      subagent: "/packages/subagent/src/index.ts",
      pi: "/packages/pi-coding-agent/src/setups.ts",
      codex: "/packages/codex-coding-agent/src/setups.ts",
      kimi: "/packages/kimi-coding-agent/src/setups.ts",
      dsh: "/packages/dsh-coding-agent/src/setups.ts",
      transport: "/packages/transport/src/index.ts",
      reactivity: "/node_modules/reactivity/dist/index.js",
    }).map(async ([key, path]) => [key, await harness.load(path)] as const),
  );
  modules = Object.fromEntries(entries);
  dir = mkdtempSync(join(tmpdir(), "context-injection-"));
});

afterAll(async () => {
  await harness.close();
  rmSync(dir, { recursive: true, force: true });
});

function setupChatRuntime(): void {
  const { di, sessions, workspaces, chat } = modules;
  di.inject(sessions.SessionManager).hooks.setup.use(({ id }: { id: string }, next: () => void) => {
    const digestStore = di.optionalInject(modules.digest.SessionDigestStore);
    const wsCatalog = di.inject(workspaces.WorkspaceCatalog);
    const cwd = wsCatalog
      .resolve(digestStore?.digests.get(id)?.get(modules.chatTypes.sessionWorkspaceIdField))
      ?.executors[0]?.folders[0]?.path.trim();
    di.useServices([
      di.createDescriptor(modules.cwd.CwdService, cwd || undefined),
      di.createDescriptor(modules.digest.SessionDigestService, { id }),
      modules.modelSelection.ModelSelectionService,
      modules.skills.SkillsService,
      modules.slashCommands.SlashCommandRegistry,
      modules.toolCall.ToolCallService,
      modules.status.SessionStatusService,
    ]);
    next();
  });
  modules.presetSetups.useAgentPresetPrepareHook();
  di.inject(sessions.SessionManager).hooks.setup.use(({ id }: { id: string }, next: () => void) => {
    di.useSetup(() => {
      const sessionInfo = di.trackSetupDependency(() => di.inject(sessions.SessionManager).sessions.get(id));
      if (!sessionInfo || sessionInfo.draft) return;
      di.useServices([
        modules.context.Context,
        modules.contextSize.ContextSizeService,
        modules.piCompaction.PiCompactionService,
        modules.agentsMd.AgentsMdService,
        modules.agentLoop.AgentLoop,
        modules.chatControl.ChatControlService,
        modules.chatTranscript.ChatTranscriptService,
        modules.contextInjection.ContextInjectionService,
      ]);
      modules.agentLoopSetups.useAgentLoop();
      modules.llmRetrySetups.useAgentLoopRetryOutputHook();
      modules.chatControlSetups.useChatControlRetryErrorHook();
      modules.chatControlSetups.useChatControlStreamChunkHook();
      modules.chatControlSetups.useChatControlOutputHook();
      modules.chatControlSetups.useChatControlErrorHook();
      modules.chatControlSetups.useChatControlRunWatch();
      modules.chatTranscriptSetups.useChatTranscriptStreamChunkHook();
      modules.chatTranscriptSetups.useChatTranscriptOutputHook();
      modules.statusSetups.useSessionStatusHook();
      modules.contextInjectionSetups.useContextInjectionSeedHook();
      modules.contextInjectionSetups.useContextInjectionUpdateHook();
      modules.instructionsSetups.useSessionInstructionsSource();
      modules.presetSetups.useAgentPresetSetup();
    });
    next();
  });
}

describe("ContextInjectionService", () => {
  it("supports SystemMessage, DeveloperMessage, scope overrides, KV-cache-safe updates, and removal", async () => {
    const {
      di,
      llm,
      providers,
      mock,
      context: contextMod,
      contextInjection,
      agentLoop,
      sqlite,
      linkedTree,
      reactivity,
    } = modules;

    const recordedRequests: any[] = [];

    class RecordingLlmProvider extends mock.ScriptedMockLlmProvider {
      override setupModel(modelId: string) {
        super.setupModel(modelId);
        const service = di.inject(di.CurrentScope).get(modules.model.ModelService);
        const origStream = service.stream.bind(service);
        service.stream = (request: any) => {
          recordedRequests.push({ ...request, model: modelId });
          return origStream(request);
        };
      }
    }

    const rootScope = di.Scope.createRoot();
    rootScope.provideAll([
      di.createDescriptor(sqlite.SqliteService, { path: join(dir, "ci.db") }),
      linkedTree.LinkedTree,
      modules.providers.ModelProviderManager,
      providers.ModelProviderManager,
      di.createDescriptor(
        (await harness.load("/packages/model-selection/src/index.ts")).ModelSelectionService,
        { model: "rec-model" },
      ),
    ]);

    const providerScope = rootScope.get(providers.ModelProviderManager).createProviderScope("rec");
    providerScope.provide(
      modules.providers.ModelProvider,
      di.createDescriptor(RecordingLlmProvider, {
        provider: "rec",
        models: [
          {
            id: "rec-model",
            name: "Recording Model",
            provider: "rec",
            contextWindow: 32_000,
            maxTokens: 4_096,
            supportsToolCalls: true,
            inputModalities: [],
          },
        ],
        handler: (ctx: any) => `reply-${ctx.callIndex + 1}`,
      }),
    );

    const sessionScope = rootScope.createChild({ id: "s1" });
    sessionScope.provideAll([
      contextMod.Context,
      agentLoop.AgentLoop,
      contextInjection.ContextInjectionService,
    ]);

    const devText = reactivity.ref("dev-v1");
    const sysText = reactivity.ref<string | undefined>("sys-v1");
    let injection!: any;

    sessionScope.setup(() => {
      modules.contextInjectionSetups.useContextInjectionSeedHook();
      modules.contextInjectionSetups.useContextInjectionUpdateHook();
      injection = di.inject(contextInjection.ContextInjectionService);
      injection.useSource(
        "sys:sec",
        () =>
          sysText.value
            ? llm.SystemMessage.create({
                sectionId: "sec",
                content: [llm.TextBlock.create({ text: sysText.value })],
              })
            : undefined,
      );
      injection.useSource(
        "dev:ctx",
        () =>
          llm.DeveloperMessage.create({
            content: [llm.TextBlock.create({ text: devText.value })],
          }),
        {
          formatUpdate: (next: any) =>
            llm.DeveloperMessage.create({
              content: [llm.TextBlock.create({ text: `UPDATED:${llm.extractText(next.content)}` })],
            }),
          formatRemoval: () =>
            llm.DeveloperMessage.create({
              content: [llm.TextBlock.create({ text: "REMOVED:dev:ctx" })],
            }),
        },
      );
    });

    const ctx = sessionScope.get(contextMod.Context);
    const loop = sessionScope.get(agentLoop.AgentLoop);

    const runUser = async (text: string) => {
      ctx.pending.push(llm.UserMessage.create({ content: [llm.TextBlock.create({ text })] }));
      await loop.run();
    };

    // Turn 1: SystemMessage projected to systemPrompt; DeveloperMessage sits before UserMessage.
    await runUser("u1");
    expect(recordedRequests[0].systemPrompt).toBe("sys-v1");
    expect(recordedRequests[0].messages).toHaveLength(2);
    expect(recordedRequests[0].messages[0]).toBeInstanceOf(llm.DeveloperMessage);
    expect(llm.extractText(recordedRequests[0].messages[0].content)).toBe("dev-v1");
    expect(llm.extractText(recordedRequests[0].messages[1].content)).toBe("u1");

    // Turn 2: Child scope overrides dev:ctx and updates sys:sec -> appended at tail, prefix intact.
    const childScope = sessionScope.createChild({ id: "override" });
    childScope.setup(() => {
      injection.useSource("dev:ctx", () =>
        llm.DeveloperMessage.create({
          content: [llm.TextBlock.create({ text: "dev-override" })],
        }),
      );
    });
    sysText.value = undefined; // SystemMessage removal
    await runUser("u2");

    expect(recordedRequests[1].systemPrompt).toBeUndefined();
    const t2Msgs = recordedRequests[1].messages.filter(
      (m: any) =>
        m instanceof llm.DeveloperMessage ||
        m instanceof llm.UserMessage ||
        m instanceof llm.AssistantMessage,
    );
    expect(llm.extractText(t2Msgs[0].content)).toBe("dev-v1");
    expect(llm.extractText(t2Msgs[1].content)).toBe("u1");
    expect(llm.extractText(t2Msgs[2].content)).toBe("reply-1");
    expect(llm.extractText(t2Msgs[3].content)).toBe("u2");
    expect(llm.extractText(t2Msgs[4].content)).toBe("dev-override");

    // Turn 3: Child scope disposed -> falls back to outer dev:ctx ("dev-v1") with outer formatUpdate.
    await childScope.dispose();
    await runUser("u3");
    const t3Msgs = recordedRequests[2].messages.filter(
      (m: any) =>
        m instanceof llm.DeveloperMessage ||
        m instanceof llm.UserMessage ||
        m instanceof llm.AssistantMessage,
    );
    expect(llm.extractText(t3Msgs.at(-1).content)).toBe("UPDATED:dev-v1");

    // Turn 4: Child-only source with formatRemoval -> disposing its scope triggers formatRemoval.
    const pluginScope = sessionScope.createChild({ id: "plugin" });
    pluginScope.setup(() => {
      injection.useSource(
        "plugin:ctx",
        () =>
          llm.DeveloperMessage.create({
            content: [llm.TextBlock.create({ text: "plugin-v1" })],
          }),
        {
          formatRemoval: () =>
            llm.DeveloperMessage.create({
              content: [llm.TextBlock.create({ text: "REMOVED:plugin:ctx" })],
            }),
        },
      );
    });
    await runUser("u4");
    expect(
      recordedRequests[3].messages.some(
        (m: any) => m instanceof llm.DeveloperMessage && llm.extractText(m.content) === "plugin-v1",
      ),
    ).toBe(true);

    await pluginScope.dispose();
    await runUser("u5");
    expect(llm.extractText(recordedRequests[4].messages.at(-1).content)).toBe("REMOVED:plugin:ctx");

    await rootScope.dispose();
  });

  it("integrates workspace.instructions across turns and forwards DeveloperMessage to ACP", async () => {
    const {
      di,
      llm,
      providers,
      mock,
      presets,
      sessions,
      sessionList,
      workspaces,
      images,
      sqlite,
      chat,
      context: contextMod,
      acpRuntime,
      transport,
    } = modules;

    const recordedRequests: any[] = [];

    class RecordingLlmProvider extends mock.ScriptedMockLlmProvider {
      override setupModel(modelId: string) {
        super.setupModel(modelId);
        const service = di.inject(di.CurrentScope).get(modules.model.ModelService);
        const origStream = service.stream.bind(service);
        service.stream = (request: any) => {
          recordedRequests.push({ ...request, model: modelId });
          return origStream(request);
        };
      }
    }

    class PrefixPreset extends presets.AgentPreset {
      override setup(): void {
        const ctx = di.inject(contextMod.Context);
        ctx.hooks.batch.use((messages: any[], next: any) =>
          ctx.batchCount === 0
            ? next([
                llm.SystemMessage.create({
                  sectionId: "base",
                  content: [llm.TextBlock.create({ text: "Base system prompt" })],
                }),
                ...messages,
              ])
            : next(messages),
        );
      }
    }

    const serverScope = di.Scope.createRoot();
    serverScope.provideAll([
      di.createDescriptor(sqlite.SqliteService, { path: join(dir, "chat.db") }),
      [transport.ServerTransport, transport.RootServerTransport],
      modules.providers.ModelProviderManager,
      modules.webSearch.WebSearchService,
      providers.ModelProviderManager,
      presets.AgentPresetRegistry,
      sessions.SessionManager,
      workspaces.WorkspaceCatalog,
      modules.instructions.SessionInstructionsService,
      images.ImageStorageService,
      modules.linkedTree.LinkedTree,
      modules.mcp.McpService,
      modules.digest.SessionDigestStore,
      modules.status.SessionStatusHostService,
    ]);
    serverScope.setup(() => {
      setupChatRuntime();
      di.inject(presets.AgentPresetRegistry).usePreset(
        PrefixPreset.create({ id: "prefix-preset", name: "Prefix Preset" }),
      );
    });

    const providerScope = serverScope.get(providers.ModelProviderManager).createProviderScope("rec");
    providerScope.provide(
      modules.providers.ModelProvider,
      di.createDescriptor(RecordingLlmProvider, {
        provider: "rec",
        models: [
          {
            id: "rec-model",
            name: "Recording Model",
            provider: "rec",
            contextWindow: 32_000,
            maxTokens: 4_096,
            supportsToolCalls: true,
            inputModalities: [],
          },
        ],
        handler: (ctx: any) => `reply-${ctx.callIndex + 1}`,
      }),
    );

    const workspaceCatalog = serverScope.get(workspaces.WorkspaceCatalog);
    workspaceCatalog.host.items.splice(0, workspaceCatalog.host.items.length, {
      id: "ws-1",
      name: "WS 1",
      executors: [{ folders: [modules.fs.OsFsPath.create({ harnessId: "local", path: dir })] }],
    });
    serverScope.get(modules.instructions.SessionInstructionsService).set("ws-1", "Initial instruction v1");

    const manager = serverScope.get(sessions.SessionManager);
    const { sessionPresetIdField } = await harness.load<
      typeof import("../../packages/agent-preset/src/index.ts")
    >("/packages/agent-preset/src/index.ts");
    const { Context } = await harness.load<typeof import("../../packages/context/src/index.ts")>(
      "/packages/context/src/index.ts",
    );
    serverScope.get(modules.digest.SessionDigestStore).get("s-1").set(sessionPresetIdField, "prefix-preset");
    await manager.create({ id: "s-1" });
    const sessionScope = manager.sessions.get("s-1")?.scope!;
    const chatSession = sessionScope.get(chat.ChatControlService);
    const context = sessionScope.get(Context);

    const runTurn = async (text: string) => {
      context.pending.push(
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text })] }),
      );
      for await (const _ of chatSession.stream()) {
      }
    };

    await runTurn("hello-1");
    expect(recordedRequests[0].systemPrompt).toBe("Base system prompt");
    expect(llm.extractText(recordedRequests[0].messages[0].content)).toBe(
      "Workspace instructions:\nInitial instruction v1",
    );

    workspaceCatalog.host.items.splice(0, 1, {
      id: "ws-1",
      name: "WS 1",
      executors: [{ folders: [modules.fs.OsFsPath.create({ harnessId: "local", path: dir })] }],
    });

    serverScope.get(modules.instructions.SessionInstructionsService).set("ws-1", "Updated instruction v2");
    await runTurn("hello-2");
    const turn2Msgs = recordedRequests[1].messages.filter(
      (m: any) =>
        m instanceof llm.DeveloperMessage ||
        m instanceof llm.UserMessage ||
        m instanceof llm.AssistantMessage,
    );
    expect(llm.extractText(turn2Msgs[0].content)).toBe(
      "Workspace instructions:\nInitial instruction v1",
    );
    expect(llm.extractText(turn2Msgs.at(-1).content)).toContain("Updated instruction v2");

    workspaceCatalog.host.items.splice(0, 1, {
      id: "ws-1",
      name: "WS 1",
      executors: [{ folders: [modules.fs.OsFsPath.create({ harnessId: "local", path: dir })] }],
    });

    serverScope.get(modules.instructions.SessionInstructionsService).set("ws-1", "");
    await runTurn("hello-3");
    expect(llm.extractText(recordedRequests[2].messages.at(-1).content)).toContain("no longer apply");

    const acpBlocks = acpRuntime.extractPromptBlocks(
      [
        llm.DeveloperMessage.create({
          content: [llm.TextBlock.create({ text: "Workspace instructions:\nUse TS" })],
        }),
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "hi" })] }),
      ],
      false,
    );
    expect(acpBlocks).toEqual([
      { type: "text", text: "<instructions>\nWorkspace instructions:\nUse TS\n</instructions>" },
      { type: "text", text: "hi" },
    ]);

    await serverScope.dispose();
  });

  it.each([
    { presetId: "pi-coding-agent", register: (m: any) => m.pi.usePiCodingAgentPreset() },
    { presetId: "codex", register: (m: any) => m.codex.useCodexCodingAgentPreset() },
    { presetId: "kimi-coding-agent", register: (m: any) => m.kimi.useKimiCodingAgentPreset() },
    { presetId: "dsh", register: (m: any) => m.dsh.useDshCodingAgentPreset() },
  ])(
    "handles workspace.instructions lifecycle (seed -> unchanged -> update -> clear -> empty -> add -> compaction) for $presetId",
    async ({ presetId, register }) => {
      const {
        di,
        llm,
        providers,
        mock,
        presets,
        sessions,
        sessionList,
        workspaces,
        images,
        sqlite,
        chat,
        transport,
      } = modules;

      const wsDir = join(dir, `ws-${presetId}`);
      mkdirSync(wsDir, { recursive: true });

      const recordedRequests: any[] = [];
      class RecordingLlmProvider extends mock.ScriptedMockLlmProvider {
        override setupModel(modelId: string) {
        super.setupModel(modelId);
        const service = di.inject(di.CurrentScope).get(modules.model.ModelService);
        const origStream = service.stream.bind(service);
        service.stream = (request: any) => {
          recordedRequests.push({ ...request, model: modelId });
          return origStream(request);
        };
      }
      }

      const serverScope = di.Scope.createRoot();
      serverScope.provideAll([
        di.createDescriptor(sqlite.SqliteService, { path: join(dir, `${presetId}.db`) }),
        [transport.ServerTransport, transport.RootServerTransport],
        modules.providers.ModelProviderManager,
        modules.webSearch.WebSearchService,
        providers.ModelProviderManager,
        presets.AgentPresetRegistry,
        sessions.SessionManager,
        workspaces.WorkspaceCatalog,
        modules.instructions.SessionInstructionsService,
        images.ImageStorageService,
        modules.linkedTree.LinkedTree,
        modules.mcp.McpService,
        modules.digest.SessionDigestStore,
        modules.status.SessionStatusHostService,
      ]);
      serverScope.setup(() => {
        setupChatRuntime();
        di.inject(sessions.SessionManager).hooks.setup.use((_, next) => {
          di.useServices([modules.subagent.SubagentService]);
          next();
        });
        register(modules);
      });

      const providerScope = serverScope.get(providers.ModelProviderManager).createProviderScope("rec");
      providerScope.provide(
        modules.providers.ModelProvider,
        di.createDescriptor(RecordingLlmProvider, {
          provider: "rec",
          models: [
            {
              id: "rec-model",
              name: "Recording Model",
              provider: "rec",
              contextWindow: 32_000,
              maxTokens: 4_096,
              supportsToolCalls: true,
              inputModalities: [],
            },
          ],
          handler: (ctx: any) => `reply-${ctx.callIndex + 1}`,
        }),
      );

      const wsCatalog = serverScope.get(workspaces.WorkspaceCatalog);
      wsCatalog.host.items.splice(0, wsCatalog.host.items.length, {
        id: "ws-1",
        name: "WS 1",
        executors: [{ folders: [modules.fs.OsFsPath.create({ harnessId: "local", path: wsDir })] }],
      });
      serverScope.get(modules.instructions.SessionInstructionsService).set("ws-1", "Rule v1");
      const manager = serverScope.get(sessions.SessionManager);
      const { sessionPresetIdField } = await harness.load<
        typeof import("../../packages/agent-preset/src/index.ts")
      >("/packages/agent-preset/src/index.ts");
      const { Context } = await harness.load<typeof import("../../packages/context/src/index.ts")>(
        "/packages/context/src/index.ts",
      );
      serverScope.get(modules.digest.SessionDigestStore).get("s-1").set(sessionPresetIdField, presetId);
      await manager.create({ id: "s-1" });
      const sessionScope = manager.sessions.get("s-1")?.scope!;
      const chatSession = sessionScope.get(chat.ChatControlService);
      const context = sessionScope.get(Context);

      const runTurn = async (text: string) => {
        context.pending.push(
          llm.UserMessage.create({ content: [llm.TextBlock.create({ text })] }),
        );
        for await (const _ of chatSession.stream()) {
        }
      };

      const devTexts = (req: any) =>
        req.messages
          .filter((m: any) => m instanceof llm.DeveloperMessage)
          .map((m: any) => llm.extractText(m.content));

      await runTurn("u1");
      expect(recordedRequests[0].systemPrompt?.length).toBeGreaterThan(0);
      expect(devTexts(recordedRequests[0])).toEqual(["Workspace instructions:\nRule v1"]);
      const u1Idx = recordedRequests[0].messages.findIndex(
        (m: any) => m instanceof llm.UserMessage && llm.extractText(m.content) === "u1",
      );
      const dev1Idx = recordedRequests[0].messages.findIndex(
        (m: any) => m instanceof llm.DeveloperMessage,
      );
      expect(dev1Idx).toBeGreaterThanOrEqual(0);
      expect(dev1Idx).toBeLessThan(u1Idx);

      await runTurn("u2");
      expect(devTexts(recordedRequests[1])).toEqual(["Workspace instructions:\nRule v1"]);
      for (let i = 0; i < recordedRequests[0].messages.length; i++) {
        expect(llm.Message.serialize(recordedRequests[1].messages[i])).toEqual(
          llm.Message.serialize(recordedRequests[0].messages[i]),
        );
      }

      wsCatalog.host.items.splice(0, 1, {
        id: "ws-1",
        name: "WS 1",
        executors: [{ folders: [modules.fs.OsFsPath.create({ harnessId: "local", path: wsDir })] }],
      });

      serverScope.get(modules.instructions.SessionInstructionsService).set("ws-1", "Rule v2");
      await runTurn("u3");
      const d3 = devTexts(recordedRequests[2]);
      expect(d3).toHaveLength(2);
      expect(d3[0]).toBe("Workspace instructions:\nRule v1");
      expect(d3[1]).toContain("Rule v2");
      expect(recordedRequests[2].messages.at(-1)).toBeInstanceOf(llm.DeveloperMessage);
      for (let i = 0; i < recordedRequests[1].messages.length; i++) {
        expect(llm.Message.serialize(recordedRequests[2].messages[i])).toEqual(
          llm.Message.serialize(recordedRequests[1].messages[i]),
        );
      }

      wsCatalog.host.items.splice(0, 1, {
        id: "ws-1",
        name: "WS 1",
        executors: [{ folders: [modules.fs.OsFsPath.create({ harnessId: "local", path: wsDir })] }],
      });

      serverScope.get(modules.instructions.SessionInstructionsService).set("ws-1", "");
      await runTurn("u4");
      const d4 = devTexts(recordedRequests[3]);
      expect(d4).toHaveLength(3);
      expect(d4[2]).toContain("no longer apply");

      await runTurn("u5");
      expect(devTexts(recordedRequests[4])).toHaveLength(3);

      wsCatalog.host.items.splice(0, 1, {
        id: "ws-1",
        name: "WS 1",
        executors: [{ folders: [modules.fs.OsFsPath.create({ harnessId: "local", path: wsDir })] }],
      });

      serverScope.get(modules.instructions.SessionInstructionsService).set("ws-1", "Rule v3");
      await runTurn("u6");
      const d6 = devTexts(recordedRequests[5]);
      expect(d6).toHaveLength(4);
      expect(d6[3]).toBe("Workspace instructions:\nRule v3");

      const loop = manager.sessions.get("s-1")?.scope!.get(modules.agentLoop.AgentLoop);
      const compactScope = modules.reactivity.effectScope();
      compactScope.run(() => {
        loop.hooks.constructMessages.use(async (ctx: any, next: any) => {
          const nextHandler = await next(ctx);
          return (batch: any) =>
            nextHandler({
              ...batch,
              messages: batch.messages.filter((m: any) => !(m instanceof llm.DeveloperMessage)),
            });
        });
      });
      await runTurn("u7");
      compactScope.stop();
      expect(devTexts(recordedRequests[6]).at(-1)).toBe("Workspace instructions:\nRule v3");

      await serverScope.dispose();
    },
  );

  it("handles codex AGENTS.md lifecycle (first -> replacement -> removal)", async () => {
    const {
      di,
      llm,
      providers,
      mock,
      presets,
      sessions,
      sessionList,
      workspaces,
      images,
      sqlite,
      chat,
      codex,
      transport,
    } = modules;

    const wsDir = join(dir, "ws-codex-agents");
    mkdirSync(wsDir, { recursive: true });
    const agentsFile = join(wsDir, "AGENTS.md");
    writeFileSync(agentsFile, "Codex rule v1\n");

    const recordedRequests: any[] = [];
    class RecordingLlmProvider extends mock.ScriptedMockLlmProvider {
      override setupModel(modelId: string) {
        super.setupModel(modelId);
        const service = di.inject(di.CurrentScope).get(modules.model.ModelService);
        const origStream = service.stream.bind(service);
        service.stream = (request: any) => {
          recordedRequests.push({ ...request, model: modelId });
          return origStream(request);
        };
      }
    }

    const serverScope = di.Scope.createRoot();
    serverScope.provideAll([
      di.createDescriptor(sqlite.SqliteService, { path: join(dir, "codex-agents.db") }),
      [transport.ServerTransport, transport.RootServerTransport],
      modules.providers.ModelProviderManager,
      modules.webSearch.WebSearchService,
      providers.ModelProviderManager,
      presets.AgentPresetRegistry,
      sessions.SessionManager,
      workspaces.WorkspaceCatalog,
      modules.instructions.SessionInstructionsService,
      images.ImageStorageService,
      modules.linkedTree.LinkedTree,
      modules.mcp.McpService,
      modules.digest.SessionDigestStore,
      modules.status.SessionStatusHostService,
    ]);
    serverScope.setup(() => {
      setupChatRuntime();
      codex.useCodexCodingAgentPreset();
    });

    const providerScope = serverScope.get(providers.ModelProviderManager).createProviderScope("rec");
    providerScope.provide(
      modules.providers.ModelProvider,
      di.createDescriptor(RecordingLlmProvider, {
        provider: "rec",
        models: [
          {
            id: "rec-model",
            name: "Recording Model",
            provider: "rec",
            contextWindow: 32_000,
            maxTokens: 4_096,
            supportsToolCalls: true,
            inputModalities: [],
          },
        ],
        handler: () => "ok",
      }),
    );

    serverScope.get(workspaces.WorkspaceCatalog).host.items.splice(0, 1, {
      id: "ws-ca",
      name: "WS CA",
      executors: [{ folders: [modules.fs.OsFsPath.create({ harnessId: "local", path: wsDir })] }],
    });

    const manager = serverScope.get(sessions.SessionManager);
    const { sessionPresetIdField } = await harness.load<
      typeof import("../../packages/agent-preset/src/index.ts")
    >("/packages/agent-preset/src/index.ts");
    const { Context } = await harness.load<typeof import("../../packages/context/src/index.ts")>(
      "/packages/context/src/index.ts",
    );
    serverScope.get(modules.digest.SessionDigestStore).get("s-ca").set(sessionPresetIdField, "codex");
    await manager.create({ id: "s-ca" });
    const sessionScope = manager.sessions.get("s-ca")?.scope!;
    const chatSession = sessionScope.get(chat.ChatControlService);
    const context = sessionScope.get(Context);
    const runTurn = async (text: string) => {
      context.pending.push(
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text })] }),
      );
      for await (const _ of chatSession.stream()) {
      }
    };

    const userTexts = (req: any) =>
      req.messages
        .filter((m: any) => m instanceof llm.UserMessage)
        .map((m: any) => llm.extractText(m.content));

    await runTurn("u1");
    expect(userTexts(recordedRequests[0]).some((t: string) => t.includes("Codex rule v1"))).toBe(true);

    writeFileSync(agentsFile, "Codex rule v2\n");
    await runTurn("u2");
    expect(
      userTexts(recordedRequests[1]).some(
        (t: string) => t.includes("Codex rule v2") && t.includes("replace all previously provided"),
      ),
    ).toBe(true);

    unlinkSync(agentsFile);
    await runTurn("u3");
    const lastCodexAgentsMsg = userTexts(recordedRequests[2]).at(-1)!;
    expect(lastCodexAgentsMsg).not.toContain("Codex rule v2");
    expect(
      lastCodexAgentsMsg.includes("no longer apply") ||
        lastCodexAgentsMsg.includes("replace all previously provided"),
    ).toBe(true);

    await serverScope.dispose();
  });

  it("handles ACP prompt extraction across initial, unchanged, updated, cleared, and restart turns", () => {
    const { llm, acpRuntime } = modules;

    const turn1 = acpRuntime.extractPromptBlocks(
      [
        llm.DeveloperMessage.create({
          content: [llm.TextBlock.create({ text: "Workspace instructions:\nRule v1" })],
        }),
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "u1" })] }),
      ],
      false,
    );
    expect(turn1).toEqual([
      { type: "text", text: "<instructions>\nWorkspace instructions:\nRule v1\n</instructions>" },
      { type: "text", text: "u1" },
    ]);

    const turn2 = acpRuntime.extractPromptBlocks(
      [
        llm.DeveloperMessage.create({
          content: [llm.TextBlock.create({ text: "Workspace instructions:\nRule v1" })],
        }),
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "u1" })] }),
        llm.AssistantMessage.create({
          provider: "acp",
          model: "acp",
          content: [llm.TextBlock.create({ text: "a1" })],
        }),
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "u2" })] }),
      ],
      false,
    );
    expect(turn2).toEqual([{ type: "text", text: "u2" }]);

    const turn3 = acpRuntime.extractPromptBlocks(
      [
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "u2" })] }),
        llm.AssistantMessage.create({
          provider: "acp",
          model: "acp",
          content: [llm.TextBlock.create({ text: "a2" })],
        }),
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "u3" })] }),
        llm.DeveloperMessage.create({
          content: [llm.TextBlock.create({ text: "Updated workspace context:\nRule v2" })],
        }),
      ],
      false,
    );
    expect(turn3).toEqual([
      { type: "text", text: "<instructions>\nUpdated workspace context:\nRule v2\n</instructions>" },
      { type: "text", text: "u3" },
    ]);

    const turn4 = acpRuntime.extractPromptBlocks(
      [
        llm.DeveloperMessage.create({
          content: [llm.TextBlock.create({ text: "Workspace instructions:\nRule v1" })],
        }),
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "u1" })] }),
        llm.AssistantMessage.create({
          provider: "acp",
          model: "acp",
          content: [llm.TextBlock.create({ text: "a1" })],
        }),
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "u4" })] }),
        llm.DeveloperMessage.create({
          content: [
            llm.TextBlock.create({
              text: "The previously provided workspace instructions and additional folders no longer apply.",
            }),
          ],
        }),
      ],
      true,
    );
    expect(turn4).toEqual([
      {
        type: "text",
        text: "<conversation_history>\nContext: Workspace instructions:\nRule v1\n\nUser: u1\n\nAssistant: a1\n</conversation_history>",
      },
      {
        type: "text",
        text: "<instructions>\nThe previously provided workspace instructions and additional folders no longer apply.\n</instructions>",
      },
      { type: "text", text: "u4" },
    ]);
  });
});
