import { brand } from "@harness/brand";
import type { ModelId, ModelProviderId } from "@harness/model";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import * as agentLoop from "../../packages/agent-loop/src/index.ts";
import * as chatControl from "../../packages/chat-control/src/index.ts";
import * as chatControlSetups from "../../packages/chat-control/src/setups.ts";
import * as contextModule from "../../packages/context/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as linkedTree from "../../packages/linked-tree/src/index.ts";
import * as llm from "../../packages/llm/src/index.ts";
import * as mockLlm from "../../packages/mock-llm/src/index.ts";
import * as modelProvider from "../../packages/model-provider/src/index.ts";
import * as modelSelection from "../../packages/model-selection/src/index.ts";
import * as sqlite from "../../packages/sqlite/src/index.ts";
import * as toolCallModule from "../../packages/tool-call/src/index.ts";
import * as toolCallSetups from "../../packages/tool-call/src/setups.ts";
import * as modelInputModule from "../../packages/model-input/src/index.ts";

async function createScope() {
  const root = di.Scope.createRoot({ id: "max-tokens-output" });
  root.provideAll([
    di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
    linkedTree.LinkedTree,
    contextModule.Context,
    modelProvider.ModelProviderManager,
    modelSelection.ModelSelectionService,
    toolCallModule.ToolCallService,
    modelInputModule.ModelInput, agentLoop.AgentLoop,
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
        toolCallModule.ZodToolDefinition.create({
          name: "echo",
          description: "Echo",
          parameters: z.object({ text: z.string() }),
          execute: ({ text }, ctx) => {
            executions += 1;
            return llm.ToolResultMessage.create({
              toolCallId: ctx.callId,
              toolName: ctx.toolName,
              content: [llm.TextBlock.create({ text: `echo:${text}` })],
            });
          },
        }),
      );
  });
  root.setup(() => chatControlSetups.useChatControlOutputHook());
  return {
    root,
    context: root.get(contextModule.Context),
    loop: root.get(agentLoop.AgentLoop),
    mock: providerScope.get(modelProvider.ModelProvider) as mockLlm.ScriptedMockLlmProvider,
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
      const downstream: llm.Message[] = [];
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
      expect(llm.extractText((head as llm.AssistantMessage).content)).toBe(
        "partial ",
      );
      expect(
        (head as llm.AssistantMessage).content.some(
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
        (message): message is llm.ToolResultMessage =>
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
        (head as llm.AssistantMessage).content.some(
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
        (message): message is llm.ToolResultMessage =>
          message instanceof llm.ToolResultMessage,
      );
      expect(result).toMatchObject({ toolCallId: "call-1", toolName: "echo", isError: true });
      expect(opened.executions()).toBe(0);
    } finally {
      opened.root.dispose();
    }
  });
});
