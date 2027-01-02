import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import * as reactivity from "reactivity";
import * as acpRuntime from "../../packages/acp-runtime/src/index.ts";
import * as agentLoop from "../../packages/agent-loop/src/index.ts";
import * as agentLoopSetups from "../../packages/agent-loop/src/setups.ts";
import * as presets from "../../packages/agent-preset/src/index.ts";
import * as presetSetups from "../../packages/agent-preset/src/setups.ts";
import * as agentsMd from "../../packages/agents-md/src/index.ts";
import * as chatControl from "../../packages/chat-control/src/index.ts";
import * as chatControlSetups from "../../packages/chat-control/src/setups.ts";
import * as chatTranscript from "../../packages/chat-transcript/src/index.ts";
import * as chatTranscriptSetups from "../../packages/chat-transcript/src/setups.ts";
import * as codex from "../../packages/codex-coding-agent/src/index.ts";
import * as context from "../../packages/context/src/index.ts";
import * as contextInjection from "../../packages/context-injection/src/index.ts";
import * as contextInjectionSetups from "../../packages/context-injection/src/setups.ts";
import * as contextSize from "../../packages/context-size/src/index.ts";
import * as cwd from "../../packages/cwd/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as dsh from "../../packages/dsh-coding-agent/src/index.ts";
import * as fs from "../../packages/fs/src/index.ts";
import * as images from "../../packages/image-storage/src/index.ts";
import * as kimi from "../../packages/kimi-coding-agent/src/index.ts";
import * as linkedTree from "../../packages/linked-tree/src/index.ts";
import * as llm from "../../packages/llm/src/index.ts";
import * as llmRetrySetups from "../../packages/llm-retry/src/setups.ts";
import * as llmSystemPrompt from "../../packages/llm-system-prompt/src/index.ts";
import * as mcp from "../../packages/mcp/src/index.ts";
import * as mock from "../../packages/mock-llm/src/index.ts";
import * as model from "../../packages/model/src/index.ts";
import * as providers from "../../packages/model-provider/src/index.ts";
import * as modelSelection from "../../packages/model-selection/src/index.ts";
import * as modelSelectionSetups from "../../packages/model-selection/src/setups.ts";
import * as pi from "../../packages/pi-coding-agent/src/index.ts";
import * as piCompaction from "../../packages/pi-compaction/src/index.ts";
import * as rpc from "../../packages/rpc/src/index.ts";
import * as digest from "../../packages/session-digest/src/index.ts";
import * as chatTypes from "../../packages/session-digest/src/types.ts";
import * as instructions from "../../packages/session-instructions/src/index.ts";
import * as instructionsSetups from "../../packages/session-instructions/src/setups.ts";
import * as sessions from "../../packages/session-manager/src/index.ts";
import * as sessionSetups from "../../packages/session-manager/src/setups.ts";
import * as status from "../../packages/session-status/src/index.ts";
import * as statusSetups from "../../packages/session-status/src/setups.ts";
import * as skills from "../../packages/skills/src/index.ts";
import * as slashCommands from "../../packages/slash-commands/src/index.ts";
import * as sqlite from "../../packages/sqlite/src/index.ts";
import * as stateSync from "../../packages/state-sync/src/index.ts";
import * as stream from "../../packages/stream/src/index.ts";
import * as subagent from "../../packages/subagent/src/index.ts";
import * as toolCall from "../../packages/tool-call/src/index.ts";
import * as transport from "../../packages/transport/src/index.ts";
import * as webSearch from "../../packages/web-search/src/index.ts";
import * as workspaces from "../../packages/workspace-catalog/src/index.ts";
import * as modelInputModule from "../../packages/model-input/src/index.ts";

const modules: Record<string, any> = {
  di,
  fs,
  llm,
  llmSystemPrompt,
  modelSelection,
  modelSelectionSetups,
  webSearch,
  model,
  providers,
  mock,
  presets,
  sessions,
  sessionSetups,
  workspaces,
  images,
  sqlite,
  linkedTree,
  chat: chatControl,
  presetSetups,
  instructionsSetups,
  instructions,
  chatTypes,
  chatControl,
  chatControlSetups,
  chatTranscript,
  chatTranscriptSetups,
  context,
  contextInjection,
  contextInjectionSetups,
  contextSize,
  cwd,
  agentsMd,
  agentLoop,
  agentLoopSetups,
  modelInput: modelInputModule,
  llmRetrySetups,
  piCompaction,
  skills,
  slashCommands,
  toolCall,
  mcp,
  digest,
  status,
  statusSetups,
  acpRuntime,
  subagent,
  pi,
  codex,
  kimi,
  dsh,
  transport,
  rpc,
  stream,
  stateSync,
  reactivity,
};

let dir: string;

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "context-injection-"));
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

function setupChatRuntime(): void {
  const { di, sessions, workspaces, chat } = modules;
  const digestStore = di.optionalInject(modules.digest.SessionDigestStore);
  const wsCatalog = di.inject(workspaces.WorkspaceCatalog);
  modules.sessionSetups.useSessionTransportSetupHook();
  di.inject(sessions.SessionManager).hooks.setup.use(({ id }: { id: string }, next: () => void) => {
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
        modelInputModule.ModelInput, modules.agentLoop.AgentLoop,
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
      modules.modelSelectionSetups.useModelSelectionSessionSync();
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
        const service = di.inject(modules.model.ModelService);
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
      modules.modelSelection.ModelSelectionService,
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
      modelInputModule.ModelInput, agentLoop.AgentLoop,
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

    await rootScope.ready();
    await sessionScope.ready();
    rootScope.get(modules.modelSelection.ModelSelectionService).select("rec-model");

    const ctx = sessionScope.get(contextMod.Context);
    const loop = sessionScope.get(agentLoop.AgentLoop);

    const runUser = async (text: string) => {
      ctx.pending.push(llm.UserMessage.create({ content: [llm.TextBlock.create({ text })] }));
      await loop.run();
    };

    const sysPromptOf = (req: any) =>
      modules.llmSystemPrompt.projectSystemPrompt(req.messages, false).systemPrompt;
    const nonSysMsgs = (req: any) =>
      modules.llmSystemPrompt.projectSystemPrompt(req.messages, false).messages;

    // Turn 1: SystemMessage projected in messages; DeveloperMessage sits before UserMessage.
    await runUser("u1");
    expect(sysPromptOf(recordedRequests[0])).toBe("sys-v1");
    expect(nonSysMsgs(recordedRequests[0])).toHaveLength(2);
    expect(nonSysMsgs(recordedRequests[0])[0]).toBeInstanceOf(llm.DeveloperMessage);
    expect(llm.extractText(nonSysMsgs(recordedRequests[0])[0].content)).toBe("dev-v1");
    expect(llm.extractText(nonSysMsgs(recordedRequests[0])[1].content)).toBe("u1");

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

    expect(sysPromptOf(recordedRequests[1])).toBeUndefined();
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
        const service = di.inject(modules.model.ModelService);
        const origStream = service.stream.bind(service);
        service.stream = (request: any) => {
          recordedRequests.push({ ...request, model: modelId });
          return origStream(request);
        };
      }
    }

    class PrefixPreset extends presets.AgentPreset {
      override readonly id = "prefix-preset" as never;
      override readonly name = "Prefix";
      override readonly description = "Prefix preset";
      override readonly icon = presets.DEFAULT_AGENT_PRESET_ICON;
      override setup(): void {
        di.inject(modules.modelInput.ModelInput).hooks.build.use(
          async (history: any[], next: any) => [
            llm.SystemMessage.create({
              sectionId: "base",
              content: [llm.TextBlock.create({ text: "Base system prompt" })],
            }),
            ...(await next(history)),
          ],
        );
      }
    }

    const serverScope = di.Scope.createRoot();
    serverScope.provideAll([
      di.createDescriptor(sqlite.SqliteService, { path: join(dir, "chat.db") }),
      [transport.ServerTransport, transport.RootServerTransport],
      modules.rpc.RpcServerService,
      modules.stream.StreamServerService,
      modules.stateSync.StateSyncServerService,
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
      di.inject(presets.AgentPresetRegistry).usePreset(PrefixPreset.create());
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

    await serverScope.ready();
    const workspaceCatalog = serverScope.get(workspaces.WorkspaceCatalog);
    workspaceCatalog.host.items.splice(0, workspaceCatalog.host.items.length, {
      id: "ws-1",
      name: "WS 1",
      executors: [{ folders: [modules.fs.OsFsPath.create({ harnessId: "local", path: dir })] }],
    });
    serverScope.get(modules.instructions.SessionInstructionsService).set("ws-1", "Initial instruction v1");

    const manager = serverScope.get(sessions.SessionManager);
    const { AgentPresetRegistry, sessionPresetField } = presets;
    const { Context } = modules.context;
    const s1Digest = serverScope.get(modules.digest.SessionDigestStore).get("s-1");
    s1Digest.set(modules.chatTypes.sessionWorkspaceIdField, "ws-1");
    s1Digest.set(sessionPresetField, serverScope.get(AgentPresetRegistry).presets.get("prefix-preset" as never)!);
    await manager.create({ id: "s-1" });
    const sessionScope = manager.sessions.get("s-1")?.scope!;
    const chatSession = sessionScope.get(chat.ChatControlService);
    const context = sessionScope.get(Context);

    const runTurn = async (text: string) => {
      const idle = chatSession.waitForIdle();
      context.pending.push(
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text })] }),
      );
      await idle;
    };

    await runTurn("hello-1");
    const sysTexts0 = recordedRequests[0].messages
      .filter((m: any) => m instanceof llm.SystemMessage)
      .map((m: any) => llm.extractText(m.content));
    const nonSys0 = recordedRequests[0].messages.filter(
      (m: any) => !(m instanceof llm.SystemMessage),
    );
    expect(sysTexts0.join("\n\n")).toBe("Base system prompt");
    expect(llm.extractText(nonSys0[0].content)).toBe(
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
    { presetId: "pi-coding-agent", register: (m: any) => m.di.inject(m.presets.AgentPresetRegistry).usePreset(m.pi.PiCodingAgentPreset.create()) },
    { presetId: "codex", register: (m: any) => m.di.inject(m.presets.AgentPresetRegistry).usePreset(m.codex.CodexCodingAgentPreset.create({ options: { multiAgent: false } })) },
    { presetId: "kimi-coding-agent", register: (m: any) => m.di.inject(m.presets.AgentPresetRegistry).usePreset(m.kimi.KimiCodingAgentPreset.create()) },
    { presetId: "dsh", register: (m: any) => m.di.inject(m.presets.AgentPresetRegistry).usePreset(m.dsh.DshCodingAgentPreset.create()) },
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
        const service = di.inject(modules.model.ModelService);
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
      modules.rpc.RpcServerService,
      modules.stream.StreamServerService,
      modules.stateSync.StateSyncServerService,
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
              contextWindow: 128_000,
              maxTokens: 4_096,
              supportsToolCalls: true,
              inputModalities: [],
            },
          ],
          handler: (ctx: any) => `reply-${ctx.callIndex + 1}`,
        }),
      );

      await serverScope.ready();
      const wsCatalog = serverScope.get(workspaces.WorkspaceCatalog);
      wsCatalog.host.items.splice(0, wsCatalog.host.items.length, {
        id: "ws-1",
        name: "WS 1",
        executors: [{ folders: [modules.fs.OsFsPath.create({ harnessId: "local", path: wsDir })] }],
      });
      serverScope.get(modules.instructions.SessionInstructionsService).set("ws-1", "Rule v1");
      const manager = serverScope.get(sessions.SessionManager);
      const { AgentPresetRegistry, sessionPresetField } = presets;
      const { Context } = modules.context;
      const s1Digest = serverScope.get(modules.digest.SessionDigestStore).get("s-1");
      s1Digest.set(modules.chatTypes.sessionWorkspaceIdField, "ws-1");
      s1Digest.set(sessionPresetField, serverScope.get(AgentPresetRegistry).presets.get(presetId as never)!);
      await manager.create({ id: "s-1" });
      const sessionScope = manager.sessions.get("s-1")?.scope!;
      const chatSession = sessionScope.get(chat.ChatControlService);
      const context = sessionScope.get(Context);

      const runTurn = async (text: string) => {
        const idle = chatSession.waitForIdle();
        context.pending.push(
          llm.UserMessage.create({ content: [llm.TextBlock.create({ text })] }),
        );
        await idle;
      };

      const devTexts = (req: any) =>
        req.messages
          .filter((m: any) => m instanceof llm.DeveloperMessage)
          .map((m: any) => llm.extractText(m.content));

      await runTurn("u1");
      expect(
        recordedRequests[0].messages.some(
          (m: any) => m instanceof llm.SystemMessage && llm.extractText(m.content).length > 0,
        ),
      ).toBe(true);
      expect(devTexts(recordedRequests[0])).toEqual(["Workspace instructions:\nRule v1"]);
      const u1Idx = recordedRequests[0].messages.findIndex(
        (m: any) => m instanceof llm.UserMessage && llm.extractText(m.content) === "u1",
      );
      const dev1Idx = recordedRequests[0].messages.findIndex(
        (m: any) => m instanceof llm.DeveloperMessage,
      );
      expect(dev1Idx).toBeGreaterThanOrEqual(0);
      expect(dev1Idx).toBeLessThan(u1Idx);

      const convMsgs = (req: any) =>
        req.messages.filter(
          (m: any) =>
            m instanceof llm.DeveloperMessage ||
            m instanceof llm.UserMessage ||
            m instanceof llm.AssistantMessage,
        );

      await runTurn("u2");
      expect(devTexts(recordedRequests[1])).toEqual(["Workspace instructions:\nRule v1"]);
      const conv0 = convMsgs(recordedRequests[0]);
      const conv1 = convMsgs(recordedRequests[1]);
      for (let i = 0; i < conv0.length; i++) {
        expect(llm.Message.serialize(conv1[i])).toEqual(llm.Message.serialize(conv0[i]));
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
      const conv2 = convMsgs(recordedRequests[2]);
      expect(conv2.at(-1)).toBeInstanceOf(llm.DeveloperMessage);
      for (let i = 0; i < conv1.length; i++) {
        expect(llm.Message.serialize(conv2[i])).toEqual(llm.Message.serialize(conv1[i]));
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

      // Stand in for a compacting ModelInput whose window no longer holds the injected messages.
      const input: any = manager.sessions.get("s-1")?.scope!.get(modules.modelInput.ModelInput);
      const load = input.load;
      input.load = async (signal: AbortSignal) =>
        (await load.call(input, signal)).filter((m: any) => !(m instanceof llm.DeveloperMessage));
      await runTurn("u7");
      input.load = load;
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
        const service = di.inject(modules.model.ModelService);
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
      modules.rpc.RpcServerService,
      modules.stream.StreamServerService,
      modules.stateSync.StateSyncServerService,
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
      di.inject(presets.AgentPresetRegistry).usePreset(codex.CodexCodingAgentPreset.create({ options: { multiAgent: false } }));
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

    await serverScope.ready();
    serverScope.get(workspaces.WorkspaceCatalog).host.items.splice(0, 1, {
      id: "ws-ca",
      name: "WS CA",
      executors: [{ folders: [modules.fs.OsFsPath.create({ harnessId: "local", path: wsDir })] }],
    });

    const manager = serverScope.get(sessions.SessionManager);
    const { AgentPresetRegistry, sessionPresetField } = presets;
    const { Context } = modules.context;
    const scaDigest = serverScope.get(modules.digest.SessionDigestStore).get("s-ca");
    scaDigest.set(modules.chatTypes.sessionWorkspaceIdField, "ws-ca");
    scaDigest.set(sessionPresetField, serverScope.get(AgentPresetRegistry).presets.get("codex" as never)!);
    await manager.create({ id: "s-ca" });
    const sessionScope = manager.sessions.get("s-ca")?.scope!;
    const chatSession = sessionScope.get(chat.ChatControlService);
    const context = sessionScope.get(Context);
    const runTurn = async (text: string) => {
      const idle = chatSession.waitForIdle();
      context.pending.push(
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text })] }),
      );
      await idle;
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
