import { brand } from "@harness/brand";
import type { ModelId, ModelProviderId } from "@harness/model";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type AgentLoopModule = typeof import("../../packages/agent-loop/src/index.ts");
type ChatControlModule = typeof import("../../packages/chat-control/src/index.ts");
type ChatControlSetupsModule = typeof import("../../packages/chat-control/src/setups.ts");
type ContextModule = typeof import("../../packages/context/src/index.ts");
type DiModule = typeof import("../../packages/di/src/index.ts");
type LinkedTreeModule = typeof import("../../packages/linked-tree/src/index.ts");
type LlmModule = typeof import("../../packages/llm/src/index.ts");
type MockLlmModule = typeof import("../../packages/mock-llm/src/index.ts");
type ModelProviderModule = typeof import("../../packages/model-provider/src/index.ts");
type ModelSelectionModule = typeof import("../../packages/model-selection/src/index.ts");
type SqliteModule = typeof import("../../packages/sqlite/src/index.ts");
type ToolCallModule = typeof import("../../packages/tool-call/src/index.ts");
type ToolCallSetupsModule = typeof import("../../packages/tool-call/src/setups.ts");

let harness: HarnessModules;
let agentLoop: AgentLoopModule;
let chatControl: ChatControlModule;
let chatControlSetups: ChatControlSetupsModule;
let contextModule: ContextModule;
let di: DiModule;
let linkedTree: LinkedTreeModule;
let llm: LlmModule;
let mockLlm: MockLlmModule;
let modelProvider: ModelProviderModule;
let modelSelection: ModelSelectionModule;
let sqlite: SqliteModule;
let toolCallModule: ToolCallModule;
let toolCallSetups: ToolCallSetupsModule;

beforeAll(async () => {
  harness = await createHarnessModules();
  [
    agentLoop,
    chatControl,
    chatControlSetups,
    contextModule,
    di,
    linkedTree,
    llm,
    mockLlm,
    modelProvider,
    modelSelection,
    sqlite,
    toolCallModule,
    toolCallSetups,
  ] = await Promise.all([
    harness.load<AgentLoopModule>("/packages/agent-loop/src/index.ts"),
    harness.load<ChatControlModule>("/packages/chat-control/src/index.ts"),
    harness.load<ChatControlSetupsModule>("/packages/chat-control/src/setups.ts"),
    harness.load<ContextModule>("/packages/context/src/index.ts"),
    harness.load<DiModule>("/packages/di/src/index.ts"),
    harness.load<LinkedTreeModule>("/packages/linked-tree/src/index.ts"),
    harness.load<LlmModule>("/packages/llm/src/index.ts"),
    harness.load<MockLlmModule>("/packages/mock-llm/src/index.ts"),
    harness.load<ModelProviderModule>("/packages/model-provider/src/index.ts"),
    harness.load<ModelSelectionModule>("/packages/model-selection/src/index.ts"),
    harness.load<SqliteModule>("/packages/sqlite/src/index.ts"),
    harness.load<ToolCallModule>("/packages/tool-call/src/index.ts"),
    harness.load<ToolCallSetupsModule>("/packages/tool-call/src/setups.ts"),
  ]);
});

afterAll(async () => {
  await harness.close();
});

async function createScope() {
  const root = di.Scope.createRoot({ id: "max-tokens-output" });
  root.provideAll([
    di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
    linkedTree.LinkedTree,
    contextModule.Context,
    modelProvider.ModelProviderManager,
    modelSelection.ModelSelectionService,
    toolCallModule.ToolCallService,
    agentLoop.AgentLoop,
    chatControl.ChatControlService,
  ]);
  await root.ready();
  root.get(modelSelection.ModelSelectionService).select(brand<ModelId>("mock-model"));
  const providerScope = root
    .get(modelProvider.ModelProviderManager)
    .createProviderScope(brand<ModelProviderId>("mock"));
  providerScope.provide(
    modelProvider.ModelProvider,
    di.createDescriptor(mockLlm.ScriptedMockLlmProvider, {
      providerId: brand<ModelProviderId>("mock"),
      models: [{ id: "mock-model", name: "Mock", provider: "mock" }],
    }),
  );
  let executions = 0;
  root.setup(() => {
    toolCallSetups.useToolCallDeclarationsHook();
    toolCallSetups.useToolCallExecuteHook();
    root
      .get(toolCallModule.ToolCallService)
      .useTool(
        toolCallModule.functionTool({
          name: "echo",
          description: "Echo",
          parameters: z.object({ text: z.string() }),
          execute: ({ text }) => {
            executions += 1;
            return [llm.TextBlock.create({ text: `echo:${text}` })];
          },
        }),
      );
  });
  root.setup(() => chatControlSetups.useChatControlOutputHook());
  return {
    root,
    context: root.get(contextModule.Context),
    loop: root.get(agentLoop.AgentLoop),
    mock: providerScope.get(modelProvider.ModelProvider) as InstanceType<
      MockLlmModule["ScriptedMockLlmProvider"]
    >,
    executions: () => executions,
  };
}

function user(text: string) {
  return llm.UserMessage.create({ content: [llm.TextBlock.create({ text })] });
}

describe("max_tokens replies", () => {
  it("does not execute truncated tool calls and runs downstream output hooks", async () => {
    const opened = await createScope();
    try {
      const downstream: InstanceType<LlmModule["Message"]>[] = [];
      opened.root.setup(() => {
        opened.loop.hooks.handleOutput.use(async ({ response }, next) => {
          downstream.push(response.message);
          await next();
        });
      });
      opened.mock.enqueue({
        text: "partial ",
        toolCalls: [{ id: "call-1", name: "echo", arguments: { text: "hi" } }],
        stopReason: llm.MaxTokensErrorInfo.create({}),
      });
      opened.context.pending.push(user("hi"));

      await opened.loop.run();

      expect(opened.executions()).toBe(0);
      expect(downstream).toHaveLength(1);
      const head = opened.context.head;
      expect(head).toBeInstanceOf(llm.AssistantMessage);
      expect(head).toBe(downstream[0]);
      expect(head?.meta.get(llm.IncompleteField)).toBeInstanceOf(llm.MaxTokensErrorInfo);
      expect(llm.extractText((head as InstanceType<LlmModule["AssistantMessage"]>).content)).toBe(
        "partial ",
      );
      expect(
        (head as InstanceType<LlmModule["AssistantMessage"]>).content.some(
          (block) => block instanceof llm.ToolCallBlock,
        ),
      ).toBe(true);
      expect(opened.context.pending).toEqual([]);
      expect(opened.loop.shouldSend()).toBe(false);

      opened.mock.enqueue({ text: "recovered" });
      opened.context.pending.push(user("next"));
      await opened.loop.run();

      const request = opened.mock.requests[1]!.request.messages;
      const result = request.find(
        (message): message is InstanceType<LlmModule["ToolResultMessage"]> =>
          message instanceof llm.ToolResultMessage,
      );
      expect(result).toMatchObject({ toolCallId: "call-1", toolName: "echo", isError: true });
      expect(result!.toolCallId).toBe("call-1");
      expect(opened.executions()).toBe(0);
    } finally {
      opened.root.dispose();
    }
  });

  it("pairs a truncated tool-only reply before the next request", async () => {
    const opened = await createScope();
    try {
      opened.mock.enqueue({
        toolCalls: [{ id: "call-1", name: "echo", arguments: { text: "hi" } }],
        stopReason: llm.MaxTokensErrorInfo.create({}),
      });
      opened.context.pending.push(user("hi"));

      await opened.loop.run();

      expect(opened.executions()).toBe(0);
      const head = opened.context.head;
      expect(head).toBeInstanceOf(llm.AssistantMessage);
      expect(
        (head as InstanceType<LlmModule["AssistantMessage"]>).content.some(
          (block) => block instanceof llm.ToolCallBlock,
        ),
      ).toBe(true);
      expect(head?.meta.get(llm.IncompleteField)).toBeInstanceOf(llm.MaxTokensErrorInfo);
      expect(opened.context.pending).toEqual([]);
      expect(opened.loop.shouldSend()).toBe(false);

      opened.mock.enqueue({ text: "recovered" });
      opened.context.pending.push(user("next"));
      await opened.loop.run();

      const request = opened.mock.requests[1]!.request.messages;
      const result = request.find(
        (message): message is InstanceType<LlmModule["ToolResultMessage"]> =>
          message instanceof llm.ToolResultMessage,
      );
      expect(result).toMatchObject({ toolCallId: "call-1", toolName: "echo", isError: true });
      expect(opened.executions()).toBe(0);
    } finally {
      opened.root.dispose();
    }
  });
});
