import { brand } from "@harness/brand";
import type { ModelId, ModelProviderId } from "@harness/model";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import type { ToolCallId } from "../../packages/llm/src/index.ts";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type AgentLoopModule = typeof import("../../packages/agent-loop/src/index.ts");
type ContextModule = typeof import("../../packages/context/src/index.ts");
type DiModule = typeof import("../../packages/di/src/index.ts");
type LinkedTreeModule = typeof import("../../packages/linked-tree/src/index.ts");
type LlmModule = typeof import("../../packages/llm/src/index.ts");
type MockLlmModule = typeof import("../../packages/mock-llm/src/index.ts");
type ModelProviderModule = typeof import("../../packages/model-provider/src/index.ts");
type ModelSelectionModule = typeof import("../../packages/model-selection/src/index.ts");
type SqliteModule = typeof import("../../packages/sqlite/src/index.ts");

let harness: HarnessModules;
let agentLoop: AgentLoopModule;
let contextModule: ContextModule;
let di: DiModule;
let linkedTree: LinkedTreeModule;
let llm: LlmModule;
let mockLlm: MockLlmModule;
let modelProvider: ModelProviderModule;
let modelSelection: ModelSelectionModule;
let sqlite: SqliteModule;

beforeAll(async () => {
  harness = await createHarnessModules();
  [agentLoop, contextModule, di, linkedTree, llm, mockLlm, modelProvider, modelSelection, sqlite] =
    await Promise.all([
      harness.load<AgentLoopModule>("/packages/agent-loop/src/index.ts"),
      harness.load<ContextModule>("/packages/context/src/index.ts"),
      harness.load<DiModule>("/packages/di/src/index.ts"),
      harness.load<LinkedTreeModule>("/packages/linked-tree/src/index.ts"),
      harness.load<LlmModule>("/packages/llm/src/index.ts"),
      harness.load<MockLlmModule>("/packages/mock-llm/src/index.ts"),
      harness.load<ModelProviderModule>("/packages/model-provider/src/index.ts"),
      harness.load<ModelSelectionModule>("/packages/model-selection/src/index.ts"),
      harness.load<SqliteModule>("/packages/sqlite/src/index.ts"),
    ]);
});

afterAll(async () => {
  await harness.close();
});

async function createScope() {
  const scope = di.Scope.createRoot({ id: "loop-session" });
  scope.provideAll([
    di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
    linkedTree.LinkedTree,
    contextModule.Context,
    modelProvider.ModelProviderManager,
    modelSelection.ModelSelectionService,
    agentLoop.AgentLoop,
  ]);
  await scope.ready();
  scope.get(modelSelection.ModelSelectionService).select(brand<ModelId>("chat"));
  const providerScope = scope
    .get(modelProvider.ModelProviderManager)
    .createProviderScope(brand<ModelProviderId>("local"));
  providerScope.provide(
    modelProvider.ModelProvider,
    di.createDescriptor(mockLlm.ScriptedMockLlmProvider, {
      providerId: brand<ModelProviderId>("local"),
      models: [{ id: "chat", name: "Chat" }],
    }),
  );
  return {
    scope,
    context: scope.get(contextModule.Context),
    loop: scope.get(agentLoop.AgentLoop),
    mock: providerScope.get(modelProvider.ModelProvider) as InstanceType<
      MockLlmModule["ScriptedMockLlmProvider"]
    >,
  };
}

function messageText(message: InstanceType<LlmModule["Message"]>): string {
  return llm.extractText((message as InstanceType<LlmModule["ContentMessage"]>).content);
}

function userMessage(text: string) {
  return llm.UserMessage.create({
    content: [llm.TextBlock.create({ text })],
  });
}

function headText(context: InstanceType<ContextModule["Context"]>) {
  const head = context.head;
  return head instanceof llm.AssistantMessage ? messageText(head) : undefined;
}

async function runUntilIdle(loop: InstanceType<AgentLoopModule["AgentLoop"]>) {
  while (loop.shouldSend()) await loop.run();
}

describe("AgentLoop with a real context and provider adapter", () => {
  it("streams a reply, commits it to the context and aggregates system prompts", async () => {
    const { scope, context, loop, mock } = await createScope();
    try {
      mock.enqueue({ text: "Hi there" });
      context.pending.push(
        llm.SystemMessage.create({ content: [llm.TextBlock.create({ text: "first" })] }),
        userMessage("hello"),
        llm.SystemMessage.create({ content: [llm.TextBlock.create({ text: "second" })] }),
      );

      await loop.run();

      expect(mock.requests).toHaveLength(1);
      const request = mock.requests[0]!.request;
      expect(request.model).toBe("chat");
      expect(request.messages).toHaveLength(3);
      expect(request.messages[0]).toBeInstanceOf(llm.SystemMessage);
      expect(messageText(request.messages[0]!)).toBe("first");
      expect(request.messages[1]).toBeInstanceOf(llm.SystemMessage);
      expect(messageText(request.messages[1]!)).toBe("second");
      expect(request.messages[2]).toBeInstanceOf(llm.UserMessage);
      expect(messageText(request.messages[2]!)).toBe("hello");
      expect(context.length).toBe(4);
      expect(context.pending).toEqual([]);
      expect(headText(context)).toBe("Hi there");

      const entries = (await Array.fromAsync(context.readBackward())).reverse();
      expect(entries).toHaveLength(4);
      expect(entries[0]!.message).toBeInstanceOf(llm.SystemMessage);
      expect(entries[1]!.message).toBeInstanceOf(llm.UserMessage);
      expect(entries[2]!.message).toBeInstanceOf(llm.SystemMessage);
      expect(entries[3]!.message).toBeInstanceOf(llm.AssistantMessage);
    } finally {
      scope.dispose();
    }
  });

  it("keeps looping while handleOutput adds new input and stops when nothing remains", async () => {
    const { scope, context, loop, mock } = await createScope();
    try {
      mock.enqueue({ text: "one" }, { text: "two" });
      let followUps = 0;
      scope.run(() =>
        loop.hooks.handleOutput.use(async (_input, next) => {
          if (followUps === 0) {
            followUps += 1;
            context.pending.push(userMessage("follow up"));
          }
          await next();
        }),
      );
      context.pending.push(userMessage("start"));

      await runUntilIdle(loop);

      expect(mock.requests).toHaveLength(2);
      expect(context.length).toBe(4);
      expect(headText(context)).toBe("two");
      const second = mock.requests[1]!.request.messages;
      expect(second.map((message) => message.constructor)).toEqual([
        llm.UserMessage,
        llm.AssistantMessage,
        llm.UserMessage,
      ]);
      expect(second.map((message) => messageText(message))).toEqual(["start", "one", "follow up"]);
    } finally {
      scope.dispose();
    }
  });

  it("aborts an in-flight request and returns the input to pending", async () => {
    const { scope, context, loop, mock } = await createScope();
    try {
      mock.enqueue(async (ctx) => {
        await ctx.waitForAbort();
        return { text: "never delivered" };
      });
      context.pending.push(userMessage("hello"));

      const running = loop.run();
      await mock.waitForRequest(1);
      expect(loop.isRunning.value).toBe(true);
      await expect(loop.run()).rejects.toThrow(
        "loop is already running for context 'loop-session'",
      );
      loop.abort(llm.AbortedErrorInfo.create({}));

      await running;
      expect(loop.isRunning.value).toBe(false);
      expect(context.length).toBe(0);
      expect(context.pending.map((m) => m.constructor)).toEqual([llm.UserMessage]);
      expect(context.state.get(agentLoop.StopField)).toBeInstanceOf(llm.AbortedErrorInfo);
    } finally {
      scope.dispose();
    }
  });

  it("recovers from a provider failure through handleError and retries the request", async () => {
    const { scope, context, loop, mock } = await createScope();
    const errors: string[] = [];
    try {
      mock.enqueue({ error: { message: "temporary upstream failure" } }, { text: "recovered" });
      scope.run(() =>
        loop.hooks.handleError.use(async (input, next) => {
          if (errors.length === 0) {
            errors.push(input.error.message);
            return;
          }
          await next();
        }),
      );
      context.pending.push(userMessage("hello"));

      await runUntilIdle(loop);

      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain("temporary upstream failure");
      expect(mock.requests).toHaveLength(2);
      expect(context.length).toBe(2);
      expect(headText(context)).toBe("recovered");
    } finally {
      scope.dispose();
    }
  });

  it("commits a max_tokens reply like a normal one without a stop record", async () => {
    const { scope, context, loop, mock } = await createScope();
    try {
      mock.enqueue({ text: "cut", stopReason: llm.MaxTokensErrorInfo.create({}) });
      context.pending.push(userMessage("hello"));

      await loop.run();
      expect(context.length).toBe(2);
      expect(context.pending).toEqual([]);
      expect(headText(context)).toBe("cut");
      expect(context.head?.meta.get(llm.IncompleteField)).toBeInstanceOf(llm.MaxTokensErrorInfo);
      expect(context.state.get(agentLoop.StopField)).toBeUndefined();
    } finally {
      scope.dispose();
    }
  });

  it("only sends while pending holds a message that triggers a step and no stop is recorded", async () => {
    const { scope, context, loop } = await createScope();
    try {
      expect(loop.shouldSend()).toBe(false);

      context.pending.push(llm.AssistantMessage.create({
        provider: "mock",
        model: "mock",
        content: [],
      }));
      expect(loop.shouldSend()).toBe(false);

      context.pending.push(llm.UserMessage.create({ content: [], triggersStep: false }));
      expect(loop.shouldSend()).toBe(false);

      context.pending.push(
        llm.ToolResultMessage.create({
          toolCallId: brand<ToolCallId>("call_1"),
          toolName: "read",
          content: [llm.TextBlock.create({ text: "ok" })],
        }),
      );
      expect(loop.shouldSend()).toBe(true);

      context.state.set(agentLoop.StopField, llm.AbortedErrorInfo.create({}));
      expect(loop.shouldSend()).toBe(false);
      context.state.delete(agentLoop.StopField);

      context.commit();
      expect(loop.shouldSend()).toBe(false);
      await context.uncommit(0);
      expect(loop.shouldSend()).toBe(true);
    } finally {
      scope.dispose();
    }
  });
});
