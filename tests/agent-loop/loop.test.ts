import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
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
  scope.get(modelSelection.ModelSelectionService).select("chat");
  const providerScope = scope.get(modelProvider.ModelProviderManager).createProviderScope("local");
  providerScope.provide(
    modelProvider.ModelProvider,
    di.createDescriptor(mockLlm.ScriptedMockLlmProvider, {
      providerId: "local",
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
  return llm.UserMessage.create({ content: [llm.TextBlock.create({ text })] });
}

function conversation(context: InstanceType<ContextModule["Context"]>) {
  return context.pending.messages.filter((message) => !(message instanceof agentLoop.RunErrorMessage));
}

async function runUntilIdle(loop: InstanceType<AgentLoopModule["AgentLoop"]>) {
  while (loop.shouldSend()) await loop.run();
}

describe("AgentLoop with a real context and provider adapter", () => {
  it("streams a reply, commits it to the context and aggregates system prompts", async () => {
    const { scope, context, loop, mock } = await createScope();
    try {
      mock.enqueue({ text: "Hi there" });
      context.pending.messages.push(
        llm.SystemMessage.create({ content: [llm.TextBlock.create({ text: "first" })] }),
        userMessage("hello"),
        llm.SystemMessage.create({ content: [llm.TextBlock.create({ text: "second" })] }),
      );

      await loop.run();

      expect(mock.requests).toHaveLength(1);
      const request = mock.requests[0]!.request;
      expect(request.model).toBe("chat");
      expect(request.systemPrompt).toBe("first\n\nsecond");
      expect(request.messages).toHaveLength(1);
      expect(request.messages[0]).toBeInstanceOf(llm.UserMessage);
      expect(messageText(request.messages[0]!)).toBe("hello");
      expect(context.pending.index).toBe(1);
      const pending = conversation(context);
      expect(pending).toHaveLength(1);
      expect(pending[0]).toBeInstanceOf(llm.AssistantMessage);
      expect(messageText(pending[0]!)).toBe("Hi there");

      const batches = [];
      for await (const batch of context.readBackward()) batches.push(batch);
      expect(batches[0]!.messages).toHaveLength(3);
      expect(batches[0]!.messages[0]).toBeInstanceOf(llm.SystemMessage);
      expect(batches[0]!.messages[1]).toBeInstanceOf(llm.UserMessage);
      expect(batches[0]!.messages[2]).toBeInstanceOf(llm.SystemMessage);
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
            context.pending.messages.push(userMessage("follow up"));
          }
          await next();
        }),
      );
      context.pending.messages.push(userMessage("start"));

      await runUntilIdle(loop);

      expect(mock.requests).toHaveLength(2);
      expect(context.pending.index).toBe(2);
      const pending = conversation(context);
      expect(pending).toHaveLength(1);
      expect(messageText(pending[0]!)).toBe("two");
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

  it("aborts an in-flight request and restores the uncommitted pending messages", async () => {
    const { scope, context, loop, mock } = await createScope();
    try {
      mock.enqueue(async (ctx) => {
        await ctx.waitForAbort();
        return { text: "never delivered" };
      });
      context.pending.messages.push(userMessage("hello"));

      const running = loop.run();
      await mock.waitForRequest(1);
      expect(loop.isRunning.value).toBe(true);
      await expect(loop.run()).rejects.toThrow(
        "loop is already running for context 'loop-session'",
      );
      loop.abort(llm.AbortedErrorInfo.create({}));

      await running;
      expect(loop.isRunning.value).toBe(false);
      expect(context.pending.index).toBe(0);
      const pending = conversation(context);
      expect(pending).toHaveLength(1);
      expect(pending[0]).toBeInstanceOf(llm.UserMessage);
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
      context.pending.messages.push(userMessage("hello"));

      await runUntilIdle(loop);

      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain("temporary upstream failure");
      expect(mock.requests).toHaveLength(2);
      expect(context.pending.index).toBe(1);
      expect(conversation(context).map((message) => messageText(message))).toEqual(["recovered"]);
    } finally {
      scope.dispose();
    }
  });

  it("commits a max_tokens reply like a normal one without a stop record", async () => {
    const { scope, context, loop, mock } = await createScope();
    try {
      mock.enqueue({ text: "cut", stopReason: llm.MaxTokensErrorInfo.create({}) });
      context.pending.messages.push(userMessage("hello"));

      await loop.run();
      expect(context.pending.index).toBe(1);
      expect(context.pending).toHaveLength(1);
      expect(context.pending.messages[0]).toBeInstanceOf(llm.AssistantMessage);
      expect(messageText(context.pending.messages[0]!)).toBe("cut");
    } finally {
      scope.dispose();
    }
  });

  it("only sends when there is input and every tool call is resolved", async () => {
    const { scope, context, loop } = await createScope();
    try {
      expect(loop.shouldSend()).toBe(false);

      context.pending.messages.push(userMessage("hello"));
      expect(loop.shouldSend()).toBe(true);

      context.pending.messages.splice(0);
      context.pending.messages.push(
        llm.AssistantMessage.create({
          provider: "local",
          model: "chat",
          content: [llm.ToolCallBlock.create({ id: "call_1", name: "read", arguments: "{}" })],
        }),
      );
      expect(loop.shouldSend()).toBe(false);

      context.pending.messages.push(
        llm.ToolResultMessage.create({
          toolCallId: "call_1",
          toolName: "read",
          content: [llm.TextBlock.create({ text: "ok" })],
        }),
      );
      expect(loop.shouldSend()).toBe(true);

      context.pending.messages.splice(0);
      const meta = new llm.MessageMeta().set(agentLoop.SupplementaryField, true);
      context.pending.messages.push(llm.UserMessage.create({ content: [], meta }));
      expect(loop.shouldSend()).toBe(false);
    } finally {
      scope.dispose();
    }
  });
});
