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

function createScope(options: { maxSteps?: number } = {}) {
  const scope = di.createRootScope();
  scope.provideAll([
    di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
    linkedTree.LinkedTree,
    di.createDescriptor(contextModule.Context, { id: "loop-session" }),
    modelProvider.ProviderManager,
    llm.LlmService,
    di.createDescriptor(modelSelection.ModelSelectionService, { provider: "local", model: "chat" }),
    di.createDescriptor(agentLoop.AgentLoop, { maxSteps: options.maxSteps }),
  ]);
  const providerScope = scope.get(modelProvider.ProviderManager).create({ id: "local" });
  providerScope.provide(
    llm.LlmProvider,
    di.createDescriptor(mockLlm.ScriptedMockLlmProvider, {
      providerId: "local",
      models: [{ id: "chat", name: "Chat" }],
    }),
  );
  return {
    scope,
    context: scope.get(contextModule.Context),
    loop: scope.get(agentLoop.AgentLoop),
    mock: providerScope.get(llm.LlmProvider) as InstanceType<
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
  return context.pending.filter((message) => !(message instanceof agentLoop.RunStopMessage));
}

describe("AgentLoop with a real context and provider adapter", () => {
  it("streams a reply, commits it to the context and aggregates system prompts", async () => {
    const { scope, context, loop, mock } = createScope({ maxSteps: 3 });
    try {
      mock.enqueue({ text: "Hi there" });
      context.pending.push(
        llm.SystemMessage.create({ content: [llm.TextBlock.create({ text: "first" })] }),
        userMessage("hello"),
        llm.SystemMessage.create({ content: [llm.TextBlock.create({ text: "second" })] }),
      );

      const reason = await loop.run();

      expect(reason).toBe("completed");
      expect(mock.requests).toHaveLength(1);
      const request = mock.requests[0]!.request;
      expect(request.model).toBe("chat");
      expect(request.systemPrompt).toBe("first\n\nsecond");
      expect(request.messages).toHaveLength(1);
      expect(request.messages[0]).toBeInstanceOf(llm.UserMessage);
      expect(messageText(request.messages[0]!)).toBe("hello");
      expect(context.batchCount).toBe(1);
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
    const { scope, context, loop, mock } = createScope({ maxSteps: 4 });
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

      const reason = await loop.run();

      expect(reason).toBe("completed");
      expect(mock.requests).toHaveLength(2);
      expect(context.batchCount).toBe(2);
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

  it("returns max_steps after the budget without committing another batch", async () => {
    const { scope, context, loop, mock } = createScope({ maxSteps: 1 });
    try {
      mock.enqueue({ text: "only" });
      scope.run(() =>
        loop.hooks.handleOutput.use(async (_input, next) => {
          context.pending.push(userMessage("again"));
          await next();
        }),
      );
      context.pending.push(userMessage("start"));

      const reason = await loop.run();

      expect(reason).toBe("max_steps");
      expect(mock.requests).toHaveLength(1);
      expect(context.batchCount).toBe(1);
      const pending = conversation(context);
      expect(pending).toHaveLength(2);
      expect(pending[1]).toBeInstanceOf(llm.UserMessage);
    } finally {
      scope.dispose();
    }
  });

  it("aborts an in-flight request and restores the uncommitted pending messages", async () => {
    const { scope, context, loop, mock } = createScope({ maxSteps: 3 });
    try {
      mock.enqueue(async (ctx) => {
        await ctx.waitForAbort();
        return { text: "never delivered" };
      });
      context.pending.push(userMessage("hello"));

      const running = loop.run();
      await mock.waitForRequest(1);
      expect(loop.isRunning).toBe(true);
      expect(() => loop.run()).toThrow("loop is already running for context 'loop-session'");
      loop.abort();

      await expect(running).resolves.toBe("aborted");
      expect(loop.isRunning).toBe(false);
      expect(context.batchCount).toBe(0);
      const pending = conversation(context);
      expect(pending).toHaveLength(1);
      expect(pending[0]).toBeInstanceOf(llm.UserMessage);
    } finally {
      scope.dispose();
    }
  });

  it("recovers from a provider failure through handleError and retries the request", async () => {
    const { scope, context, loop, mock } = createScope({ maxSteps: 3 });
    const errors: string[] = [];
    try {
      mock.enqueue({ error: { message: "temporary upstream failure" } }, { text: "recovered" });
      scope.run(() =>
        loop.hooks.handleError.use(async (error, next) => {
          if (errors.length === 0) {
            errors.push(error instanceof Error ? error.message : String(error));
            return;
          }
          await next();
        }),
      );
      context.pending.push(userMessage("hello"));

      const reason = await loop.run();

      expect(reason).toBe("completed");
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain("temporary upstream failure");
      expect(mock.requests).toHaveLength(2);
      expect(context.batchCount).toBe(1);
      expect(conversation(context).map((message) => messageText(message))).toEqual([
        "recovered",
      ]);
    } finally {
      scope.dispose();
    }
  });

  it("stops on max_tokens and uncommits the request batch", async () => {
    const { scope, context, loop, mock } = createScope();
    try {
      mock.enqueue({ text: "cut", stopReason: "max_tokens" });
      context.pending.push(userMessage("hello"));

      await expect(loop.run()).resolves.toBe("max_tokens");
      expect(context.batchCount).toBe(0);
      expect(conversation(context)).toHaveLength(1);
    } finally {
      scope.dispose();
    }
  });

  it("only sends when there is input and every tool call is resolved", () => {
    const { scope, context, loop } = createScope();
    try {
      expect(loop.shouldSend()).toBe(false);

      context.pending.push(userMessage("hello"));
      expect(loop.shouldSend()).toBe(true);

      context.pending.splice(0);
      context.pending.push(
        llm.AssistantMessage.create({
          provider: "local",
          model: "chat",
          content: [llm.ToolCallBlock.create({ id: "call_1", name: "read", arguments: "{}" })],
        }),
      );
      expect(loop.shouldSend()).toBe(false);

      context.pending.push(
        llm.ToolResultMessage.create({
          toolCallId: "call_1",
          toolName: "read",
          content: [llm.TextBlock.create({ text: "ok" })],
        }),
      );
      expect(loop.shouldSend()).toBe(true);

      context.pending.splice(0);
      const meta = new llm.MessageMeta().set(agentLoop.SupplementaryField, true);
      context.pending.push(llm.UserMessage.create({ content: [], meta }));
      expect(loop.shouldSend()).toBe(false);
    } finally {
      scope.dispose();
    }
  });
});
