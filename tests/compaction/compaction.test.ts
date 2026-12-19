import { brand } from "@harness/brand";
import type { ModelId, ModelProviderId } from "@harness/model";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import type { ToolCallId } from "../../packages/llm/src/index.ts";
import type { CompactionInput } from "../../packages/pi-compaction/src/index.ts";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type AgentLoopModule = typeof import("../../packages/agent-loop/src/index.ts");
type CompactionModule = typeof import("../../packages/pi-compaction/src/index.ts");
type CompactionSetupsModule = typeof import("../../packages/pi-compaction/src/setups.ts");
type ContextModule = typeof import("../../packages/context/src/index.ts");
type ContextSizeModule = typeof import("../../packages/context-size/src/index.ts");
type ContextSizeSetupsModule = typeof import("../../packages/context-size/src/setups.ts");
type DiModule = typeof import("../../packages/di/src/index.ts");
type LinkedTreeModule = typeof import("../../packages/linked-tree/src/index.ts");
type LlmModule = typeof import("../../packages/llm/src/index.ts");
type MockLlmModule = typeof import("../../packages/mock-llm/src/index.ts");
type LlmSystemPromptModule = typeof import("../../packages/llm-system-prompt/src/index.ts");
type ModelProviderModule = typeof import("../../packages/model-provider/src/index.ts");
type ModelSelectionModule = typeof import("../../packages/model-selection/src/index.ts");
type SqliteModule = typeof import("../../packages/sqlite/src/index.ts");

let harness: HarnessModules;
let agentLoop: AgentLoopModule;
let compactionModule: CompactionModule;
let compactionSetups: CompactionSetupsModule;
let contextModule: ContextModule;
let contextSize: ContextSizeModule;
let contextSizeSetups: ContextSizeSetupsModule;
let di: DiModule;
let linkedTree: LinkedTreeModule;
let llm: LlmModule;
let mockLlm: MockLlmModule;
let llmSystemPrompt: LlmSystemPromptModule;
let modelProvider: ModelProviderModule;
let modelSelection: ModelSelectionModule;
let sqlite: SqliteModule;

beforeAll(async () => {
  harness = await createHarnessModules();
  [
    agentLoop,
    compactionModule,
    compactionSetups,
    contextModule,
    contextSize,
    contextSizeSetups,
    di,
    linkedTree,
    llm,
    mockLlm,
    llmSystemPrompt,
    modelProvider,
    modelSelection,
    sqlite,
  ] = await Promise.all([
    harness.load<AgentLoopModule>("/packages/agent-loop/src/index.ts"),
    harness.load<CompactionModule>("/packages/pi-compaction/src/index.ts"),
    harness.load<CompactionSetupsModule>("/packages/pi-compaction/src/setups.ts"),
    harness.load<ContextModule>("/packages/context/src/index.ts"),
    harness.load<ContextSizeModule>("/packages/context-size/src/index.ts"),
    harness.load<ContextSizeSetupsModule>("/packages/context-size/src/setups.ts"),
    harness.load<DiModule>("/packages/di/src/index.ts"),
    harness.load<LinkedTreeModule>("/packages/linked-tree/src/index.ts"),
    harness.load<LlmModule>("/packages/llm/src/index.ts"),
    harness.load<MockLlmModule>("/packages/mock-llm/src/index.ts"),
    harness.load<LlmSystemPromptModule>("/packages/llm-system-prompt/src/index.ts"),
    harness.load<ModelProviderModule>("/packages/model-provider/src/index.ts"),
    harness.load<ModelSelectionModule>("/packages/model-selection/src/index.ts"),
    harness.load<SqliteModule>("/packages/sqlite/src/index.ts"),
  ]);
});

afterAll(async () => {
  await harness.close();
});

type Message = InstanceType<LlmModule["Message"]>;

function messageText(message: Message): string {
  return llm.extractText((message as InstanceType<LlmModule["ContentMessage"]>).content);
}

function summary(from: number, to: number, text = "summary") {
  return compactionModule.CompactionSummaryMessage.create({
    from,
    to,
    content: [llm.TextBlock.create({ text })],
  });
}

interface ScopeOptions {
  readonly maxTokens?: number;
  readonly summarize?: (input: CompactionInput) => Promise<Message>;
}

async function createScope(options: ScopeOptions = {}) {
  const scope = di.Scope.createRoot({ id: "compaction" });
  scope.provideAll([
    di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
    linkedTree.LinkedTree,
    contextModule.Context,
    modelProvider.ModelProviderManager,
    modelSelection.ModelSelectionService,
    contextSize.ContextSizeService,
    compactionModule.PiCompactionService,
    agentLoop.AgentLoop,
  ]);
  scope.get(modelSelection.ModelSelectionService).select(brand<ModelId>("chat"));
  const providerScope = scope
    .get(modelProvider.ModelProviderManager)
    .createProviderScope(brand<ModelProviderId>("local"));
  providerScope.provide(modelProvider.ModelProvider,
    di.createDescriptor(mockLlm.ScriptedMockLlmProvider, {
      providerId: brand<ModelProviderId>("local"),
      models: [{ id: "chat", name: "Chat" }],
    }),
  );
  const summarize = options.summarize ?? (async () => summary(0, 0, "compacted summary"));
  scope.setup(() => {
    contextSizeSetups.useContextSize();
    const compactionOpts = { maxTokens: options.maxTokens, keepRecentTokens: 1 };
    compactionSetups.useCompactionConstructMessagesHook(compactionOpts);
    compactionSetups.useCompactionHandleErrorHook();
    scope
      .get(compactionModule.PiCompactionService)
      .hooks.compact.use(async (input) => [await summarize(input)]);
  });
  await scope.ready();
  return {
    scope,
    context: scope.get(contextModule.Context),
    loop: scope.get(agentLoop.AgentLoop),
    compaction: scope.get(compactionModule.PiCompactionService),
    mock: providerScope.get(modelProvider.ModelProvider) as InstanceType<
      MockLlmModule["ScriptedMockLlmProvider"]
    >,
  };
}

function user(text: string) {
  return llm.UserMessage.create({ content: [llm.TextBlock.create({ text })] });
}

function assistant(text: string) {
  return llm.AssistantMessage.create({
    provider: "local",
    model: "chat",
    content: [llm.TextBlock.create({ text })],
  });
}

function system(text: string) {
  return llm.SystemMessage.create({ content: [llm.TextBlock.create({ text })] });
}

function seed(context: InstanceType<ContextModule["Context"]>): void {
  context.pending.push(system("old system"), user("old user message with enough text"));
  context.commit();
  context.pending.push(assistant("old assistant reply"));
  context.commit();
}

function requestShape(request: { messages: readonly Message[] }) {
  const { systemPrompt, messages } = llmSystemPrompt.projectSystemPrompt(request.messages, false);
  return {
    systemPrompt,
    messages: messages.map((message) => [message.constructor, messageText(message)]),
  };
}

describe("useCompaction", () => {
  it("compacts old batches over budget and prepends the summary to recent messages", async () => {
    const summarized: (readonly Message[])[] = [];
    const { scope, context, loop, compaction, mock } = await createScope({
      maxTokens: 5,
      summarize: async ({ messages, throughIndex }) => {
        summarized.push(messages);
        return summary(0, throughIndex);
      },
    });
    try {
      mock.enqueue({ text: "done" });
      seed(context);
      context.pending.push(user("recent question"));
      context.commit();

      await loop.run();

      expect(mock.requests).toHaveLength(1);
      expect(requestShape(mock.requests[0]!.request)).toEqual({
        systemPrompt: "old system",
        messages: [
          [compactionModule.CompactionSummaryMessage, "summary"],
          [llm.UserMessage, "recent question"],
        ],
      });
      expect(summarized).toHaveLength(1);
      const summarizedMessages = summarized[0]!;
      expect(summarizedMessages.map((message) => messageText(message))).toEqual([
        "old user message with enough text",
        "old assistant reply",
      ]);
      expect(summarizedMessages[0]).toBeInstanceOf(llm.UserMessage);
      expect(summarizedMessages[1]).toBeInstanceOf(llm.AssistantMessage);
      const slice = await compaction.latestSlice();
      expect(slice).toMatchObject({ from: 0, to: 2 });
      expect(slice?.systemMessages.map((message) => llm.extractText(message.content))).toEqual([
        "old system",
      ]);
      expect(context.length).toBe(4);
    } finally {
      scope.dispose();
    }
  });

  it("keeps system messages from compacted batches in front of recent system prompts", async () => {
    const { scope, context, loop, mock } = await createScope({ maxTokens: 5 });
    try {
      mock.enqueue({ text: "done" });
      seed(context);
      context.pending.push(system("recent system"), user("recent question"));

      await loop.run();

      expect(
        llmSystemPrompt.projectSystemPrompt(mock.requests[0]!.request.messages, false).systemPrompt,
      ).toBe("old system\n\nrecent system");
    } finally {
      scope.dispose();
    }
  });

  it("drops leading tool results and unresolved tool calls at the slice boundary", async () => {
    const { scope, context, loop, compaction, mock } = await createScope();
    try {
      context.pending.push(assistant("old"));
      context.commit();
      const orphanResult = llm.ToolResultMessage.create({
        toolCallId: brand<ToolCallId>("orphan"),
        toolName: "read",
        content: [llm.TextBlock.create({ text: "orphan" })],
      });
      const toolCall = (id: string) =>
        llm.ToolCallBlock.create({ id: brand<ToolCallId>(id), name: "read", arguments: "{}" });
      const callMessage = llm.AssistantMessage.create({
        provider: "local",
        model: "chat",
        content: [
          llm.TextBlock.create({ text: "working" }),
          toolCall("resolved"),
          toolCall("unresolved"),
        ],
      });
      const resolvedResult = llm.ToolResultMessage.create({
        toolCallId: brand<ToolCallId>("resolved"),
        toolName: "read",
        content: [llm.TextBlock.create({ text: "ok" })],
      });
      const tail = [orphanResult, callMessage, resolvedResult, user("next")];

      await compaction.compact(0);
      context.pending.push(...tail);
      context.commit();
      const ctx = new agentLoop.ConstructContext();
      const handleEntry = await loop.hooks.constructMessages.run(
        { context: ctx, signal: new AbortController().signal },
        () => (entry) => ctx.prepend([entry.message]),
      );
      for await (const entry of context.readBackward()) {
        await handleEntry(entry);
        if (ctx.done) break;
      }
      const messages = ctx.toMessages();
      const payload = { systemPrompt: "runtime system", messages };

      expect(messageText(payload.messages[0]!)).toBe("compacted summary");
      const filtered = payload.messages[1] as InstanceType<LlmModule["AssistantMessage"]>;
      expect(filtered.content).toHaveLength(2);
      expect(filtered.content[0]).toBeInstanceOf(llm.TextBlock);
      expect(filtered.content[1]).toMatchObject({ id: "resolved" });
      expect(payload.messages[2]).toBe(resolvedResult);
      expect(payload.messages[3]).toBe(tail[3]);
      expect(payload.messages).toHaveLength(4);
      expect(payload.systemPrompt).toBe("runtime system");
      expect(mock.requests).toHaveLength(0);
    } finally {
      scope.dispose();
    }
  });

  it("recovers from a context-overflow error by compacting and un-batching the failed attempt", async () => {
    let summarizeCalls = 0;
    const { scope, context, loop, mock } = await createScope({
      summarize: async () => {
        summarizeCalls += 1;
        return summary(0, 1, "overflow summary");
      },
    });
    try {
      mock.enqueue(
        { error: { message: "maximum context length exceeded" } },
        { text: "recovered" },
      );
      seed(context);
      context.pending.push(user("recent question"));

      while (loop.shouldSend()) await loop.run();

      expect(mock.requests).toHaveLength(2);
      expect(summarizeCalls).toBe(1);
      expect(requestShape(mock.requests[1]!.request)).toEqual({
        systemPrompt: "old system",
        messages: [
          [compactionModule.CompactionSummaryMessage, "overflow summary"],
          [llm.UserMessage, "recent question"],
        ],
      });
      expect(context.length).toBe(4);
    } finally {
      scope.dispose();
    }
  });
});

describe("defaultIsContextOverflowError", () => {
  it("recognises common provider overflow messages and ignores others", () => {
    expect(compactionModule.defaultIsContextOverflowError("context_length_exceeded")).toBe(true);
    expect(compactionModule.defaultIsContextOverflowError("maximum context window reached")).toBe(
      true,
    );
    expect(
      compactionModule.defaultIsContextOverflowError("prompt is too long for this model"),
    ).toBe(true);
    expect(compactionModule.defaultIsContextOverflowError("too many tokens in request")).toBe(true);
    expect(compactionModule.defaultIsContextOverflowError("token limit exceeded")).toBe(true);
    expect(compactionModule.defaultIsContextOverflowError("rate limit exceeded")).toBe(false);
    expect(compactionModule.defaultIsContextOverflowError("")).toBe(false);
  });
});
