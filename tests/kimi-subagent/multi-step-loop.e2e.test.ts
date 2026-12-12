import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

let harness: HarnessModules;
let modules: Record<string, any>;

beforeAll(async () => {
  harness = await createHarnessModules();
  const entries = await Promise.all(
    Object.entries({
      di: "/packages/di/src/index.ts",
      reactivity: "reactivity",
      llm: "/packages/llm/src/index.ts",
      providers: "/packages/model-provider/src/index.ts",
      mock: "/packages/mock-llm/src/index.ts",
      presets: "/packages/agent-preset/src/index.ts",
      workspaces: "/packages/workspace-catalog/src/index.ts",
      images: "/packages/image-storage/src/index.ts",
      sqlite: "/packages/sqlite/src/index.ts",
      linkedTree: "/packages/linked-tree/src/index.ts",
      context: "/packages/context/src/index.ts",
      contextSize: "/packages/context-size/src/index.ts",
      cwd: "/packages/cwd/src/index.ts",
      agentLoop: "/packages/agent-loop/src/index.ts",
      agentLoopSetups: "/packages/agent-loop/src/setups.ts",
      chatControl: "/packages/chat-control/src/index.ts",
      chatControlSetups: "/packages/chat-control/src/setups.ts",
      chatTranscript: "/packages/chat-transcript/src/index.ts",
      chatTranscriptSetups: "/packages/chat-transcript/src/setups.ts",
      digest: "/packages/session-digest/src/index.ts",
      sessions: "/packages/session-manager/src/index.ts",
      status: "/packages/session-status/src/index.ts",
      modelSelection: "/packages/model-selection/src/index.ts",
      modelSelectionSetups: "/packages/model-selection/src/setups.ts",
      skills: "/packages/skills/src/index.ts",
      subagent: "/packages/subagent/src/index.ts",
      subagentSetups: "/packages/subagent/src/setups.ts",
      toolCall: "/packages/tool-call/src/index.ts",
      toolCallSetups: "/packages/tool-call/src/setups.ts",
      kimiSubagent: "/packages/kimi-subagent/src/index.ts",
    }).map(async ([key, path]) => [key, await harness.load(path)] as const),
  );
  modules = Object.fromEntries(entries);
});

afterAll(async () => {
  await harness.close();
});

async function createSubagentHarness(
  handler: (ctx: {
    readonly sessionCallIndex: number;
    toolCall(name: string, arguments_: Record<string, unknown>): void;
  }) => Promise<string>,
) {
  const {
    di,
    llm,
    providers,
    mock,
    presets,
    workspaces,
    images,
    sqlite,
    linkedTree,
    context,
    contextSize,
    cwd,
    agentLoop,
    agentLoopSetups,
    chatControl,
    chatControlSetups,
    chatTranscript,
    chatTranscriptSetups,
    digest,
    sessions,
    status,
    modelSelection,
    modelSelectionSetups,
    skills,
    subagentSetups,
    toolCall,
    toolCallSetups,
    kimiSubagent,
  } = modules;

  const root = di.Scope.createRoot();
  root.provideAll([
    di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
    linkedTree.LinkedTree,
    providers.ModelProviderManager,
    presets.AgentPresetRegistry,
    workspaces.WorkspaceCatalog,
    images.ImageStorageService,
    sessions.SessionManager,
    digest.SessionDigestStore,
    status.SessionStatusHostService,
  ]);

  root.setup(() => {
    const manager = di.inject(sessions.SessionManager);
    manager.hooks.setup.use(({ id, scope }, next) => {
      scope.provide(
        di.Scope as any,
        di.createDescriptor(
          class extends di.Scope {
            constructor() {
              return scope as any;
            }
          } as any,
        ),
      );
      di.useServices([
        di.createDescriptor(cwd.CwdService, process.cwd()),
        di.createDescriptor(digest.SessionDigestService, { id }),
        modelSelection.ModelSelectionService,
        skills.SkillsService,
        context.Context,
        contextSize.ContextSizeService,
        toolCall.ToolCallService,
        agentLoop.AgentLoop,
        chatControl.ChatControlService,
        chatTranscript.ChatTranscriptService,
      ]);
      modelSelectionSetups.useModelSelectionSessionSync();
      agentLoopSetups.useAgentLoop();
      chatControlSetups.useChatControlBatchHook();
      chatControlSetups.useChatControlStreamChunkHook();
      chatControlSetups.useChatControlOutputHook();
      chatControlSetups.useChatControlErrorHook();
      {
        const control = di.inject(chatControl.ChatControlService);
        const ctx = di.inject(context.Context);
        const loop = di.inject(agentLoop.AgentLoop);
        modules.reactivity.watch(
          () => loop.isRunning.value,
          (running, wasRunning) => {
            if (running && !wasRunning) control.beginRun();
            else if (
              !running &&
              wasRunning &&
              (!loop.shouldSend() ||
                ctx.pending.some((m: any) => m instanceof agentLoop.RunErrorMessage))
            ) {
              control.finishRun(ctx);
            }
          },
          { immediate: true, flush: "sync" },
        );
      }
      chatTranscriptSetups.useChatTranscriptPendingWatch();
      chatTranscriptSetups.useChatTranscriptRunWatch();
      chatTranscriptSetups.useChatTranscriptRunEndHook();
      chatTranscriptSetups.useChatTranscriptBatchHook();
      chatTranscriptSetups.useChatTranscriptStreamChunkHook();
      chatTranscriptSetups.useChatTranscriptOutputHook();
      toolCallSetups.useToolCallBatchDedupHook();
      toolCallSetups.useToolCallDeclarationsHook();
      toolCallSetups.useToolCallExecuteHook();
      next();
    });
    subagentSetups.useSubagentSetupHook();
    manager.hooks.setup.use(({ id }, next) => {
      const session = manager.sessions.get(id);
      if (session?.parentId === undefined) {
        di.useServices([kimiSubagent.KimiSubagentService]);
      } else {
        const parentScope = manager.sessions.get(session.parentId)?.scope;
        const parentSubagents = parentScope?.getOptional(kimiSubagent.KimiSubagentService);
        const tools = di.inject(toolCall.ToolCallService);
        tools.useTool(
          toolCall.functionTool({
            name: "EchoTool",
            description: "Echo input text",
            parameters: z.object({ text: z.string() }),
            execute: async ({ text }: { text: string }) => [
              llm.TextBlock.create({ text: `echo:${text}` }),
            ],
          }),
        );
        const meta = di
          .inject(digest.SessionDigestStore)
          .digests.get(id)
          ?.get(kimiSubagent.KimiSubagentMetaField);
        const profile = meta ? parentSubagents?.profiles.get(meta.profileName) : undefined;
        if (profile && parentSubagents) {
          parentSubagents.hooks.setupSubagent.run(
            {
              scope: di.inject(di.CurrentScope),
              agentId: id,
              profile,
              cwd: process.cwd(),
            },
            () => {},
          );
        }
      }
      next();
    });
  });

  await root.ready();

  const providerScope = root.get(providers.ModelProviderManager).createProviderScope("mock");
  providerScope.provide(
    providers.ModelProvider,
    di.createDescriptor(mock.ScriptedMockLlmProvider, {
      providerId: "mock",
      models: [{ id: "mock-model", name: "Mock", provider: "mock" }],
      handler,
    }),
  );
  await providerScope.ready();
  const scripted = providerScope.get(providers.ModelProvider);

  const manager = root.get(sessions.SessionManager);
  const parentId = await manager.create({ id: "kimi-subagent-test-session" });
  const sessionScope = manager.sessions.get(parentId)!.scope;
  sessionScope.get(modelSelection.ModelSelectionService).select("mock-model");

  const service = sessionScope.get(kimiSubagent.KimiSubagentService);
  service.configure({
    defaultSecondaryModel: "mock-model",
    secondaryModels: [{ alias: "mock-model", provider: "mock", model: "mock-model" }],
  });
  service.profiles.register({
    name: "echo-test",
    description: "Test profile with EchoTool",
    tools: ["EchoTool"],
    roleInstructions: "Use EchoTool.",
    readOnly: true,
  });

  return { root, service, scripted };
}

describe("kimi-subagent multi-step AgentLoop execution", () => {
  it("completes multi-step tool call loops before returning final reply", async () => {
    const { root, service, scripted } = await createSubagentHarness(async (ctx) => {
      if (ctx.sessionCallIndex === 0) {
        ctx.toolCall("EchoTool", { text: "hello" });
        return "Calling echo tool...";
      }
      return "Final answer after echo.";
    });

    try {
      const handle = await service.launch({
        profileName: "echo-test",
        description: "Multi-step echo",
        prompt: "Run EchoTool and report the final answer.",
      });
      const outcome = await handle.completion;

      expect(service.snapshot(handle.agentId)?.toolCount).toBe(1);
      expect(scripted.requests).toHaveLength(2);
      expect(outcome.error).toBeUndefined();
      expect(outcome.status).toBe("completed");
      expect(outcome.stopReason).toBe("completed");
      expect(outcome.result).toBe("Final answer after echo.");
    } finally {
      await root.get(modules.sqlite.SqliteService).close();
      root.dispose();
    }
  });

  it("stops and reports failure when an unhandled LLM error occurs", async () => {
    const { root, service, scripted } = await createSubagentHarness(async () => {
      throw new Error("Simulated provider failure 500");
    });

    try {
      const handle = await service.launch({
        profileName: "echo-test",
        description: "Error termination",
        prompt: "Trigger provider error.",
      });
      const outcome = await handle.completion;

      expect(outcome.status).toBe("failed");
      expect(outcome.stopReason).toBe("provider_error");
      expect(outcome.error).toContain("Simulated provider failure 500");
      expect(scripted.requests.length).toBeGreaterThanOrEqual(1);
    } finally {
      await root.get(modules.sqlite.SqliteService).close();
      root.dispose();
    }
  });
});
