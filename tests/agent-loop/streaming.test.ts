import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type AgentLoopModule = typeof import("../../packages/agent-loop/src/index.ts");
type ContextModule = typeof import("../../packages/context/src/index.ts");
type DiModule = typeof import("../../packages/di/src/index.ts");
type LinkedTreeModule = typeof import("../../packages/linked-tree/src/index.ts");
type LlmModule = typeof import("../../packages/llm/src/index.ts");
type MockLlmModule = typeof import("../../packages/mock-llm/src/index.ts");
type ModelModule = typeof import("../../packages/model/src/index.ts");
type ModelProviderModule = typeof import("../../packages/model-provider/src/index.ts");
type ModelSelectionModule = typeof import("../../packages/model-selection/src/index.ts");
type SqliteModule = typeof import("../../packages/sqlite/src/index.ts");
type ToolCallModule = typeof import("../../packages/tool-call/src/index.ts");
type ToolCallSetupsModule = typeof import("../../packages/tool-call/src/setups.ts");

let harness: HarnessModules;
let agentLoop: AgentLoopModule;
let contextModule: ContextModule;
let di: DiModule;
let linkedTree: LinkedTreeModule;
let llm: LlmModule;
let mockLlm: MockLlmModule;
let modelApi: ModelModule;
let modelProvider: ModelProviderModule;
let modelSelection: ModelSelectionModule;
let sqlite: SqliteModule;
let toolCallModule: ToolCallModule;
let toolCallSetups: ToolCallSetupsModule;

beforeAll(async () => {
  harness = await createHarnessModules();
  [
    agentLoop,
    contextModule,
    di,
    linkedTree,
    llm,
    mockLlm,
    modelApi,
    modelProvider,
    modelSelection,
    sqlite,
    toolCallModule,
    toolCallSetups,
  ] = await Promise.all([
    harness.load<AgentLoopModule>("/packages/agent-loop/src/index.ts"),
    harness.load<ContextModule>("/packages/context/src/index.ts"),
    harness.load<DiModule>("/packages/di/src/index.ts"),
    harness.load<LinkedTreeModule>("/packages/linked-tree/src/index.ts"),
    harness.load<LlmModule>("/packages/llm/src/index.ts"),
    harness.load<MockLlmModule>("/packages/mock-llm/src/index.ts"),
    harness.load<ModelModule>("/packages/model/src/index.ts"),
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
  const root = di.Scope.createRoot({ id: "streaming" });
  root.provideAll([
    di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
    linkedTree.LinkedTree,
    contextModule.Context,
    modelProvider.ModelProviderManager,
    modelSelection.ModelSelectionService,
    toolCallModule.ToolCallService,
    agentLoop.AgentLoop,
  ]);
  await root.ready();
  root.get(modelSelection.ModelSelectionService).select("mock-model");
  const providerScope = root.get(modelProvider.ModelProviderManager).createProviderScope("mock");
  providerScope.provide(
    modelProvider.ModelProvider,
    di.createDescriptor(mockLlm.ScriptedMockLlmProvider, {
      providerId: "mock",
      models: [{ id: "mock-model", name: "Mock", provider: "mock" }],
      chunkSize: 1,
    }),
  );
  return {
    root,
    context: root.get(contextModule.Context),
    loop: root.get(agentLoop.AgentLoop),
    mock: providerScope.get(modelProvider.ModelProvider) as InstanceType<
      MockLlmModule["ScriptedMockLlmProvider"]
    >,
  };
}

function user(text: string) {
  return llm.UserMessage.create({ content: [llm.TextBlock.create({ text })] });
}

function pendingText(context: InstanceType<ContextModule["Context"]>): string[] {
  return context.pending.messages
    .filter((message) => message instanceof llm.AssistantMessage)
    .map((message) =>
      llm.extractText((message as InstanceType<LlmModule["ContentMessage"]>).content),
    );
}

describe("agent loop streaming", () => {
  it("updates the pending assistant message for each streamed chunk and applies streamChunk overrides", async () => {
    const opened = await createScope();
    try {
      const snapshots: string[] = [];
      opened.root.run(() =>
        opened.loop.hooks.streamChunk.use(async (chunk, next) => {
          const rewritten =
            chunk instanceof llm.TextDeltaChunk
              ? llm.TextDeltaChunk.create({ index: chunk.index, delta: chunk.delta.toUpperCase() })
              : chunk;
          await next(rewritten);
          if (chunk instanceof llm.TextDeltaChunk) {
            snapshots.push(pendingText(opened.context).join(""));
          }
        }),
      );
      opened.mock.enqueue({ text: "abc" });
      opened.context.pending.messages.push(user("go"));

      await opened.loop.run();
      expect(snapshots).toEqual(["A", "AB", "ABC"]);
      expect(pendingText(opened.context)).toEqual(["abc"]);
      expect(opened.context.pending.messages.filter((m) => m instanceof llm.UserMessage)).toHaveLength(0);
      expect(opened.mock.requests).toHaveLength(1);
      expect(
        opened.mock.requests[0]!.request.messages.map((message) =>
          llm.extractText((message as InstanceType<LlmModule["ContentMessage"]>).content),
        ),
      ).toEqual(["go"]);
    } finally {
      opened.root.dispose();
    }
  });

  it("returns a tool validation failure alongside successful sibling calls", async () => {
    const opened = await createScope();
    const calls: string[] = [];
    class ScopedToolCalls extends toolCallModule.ToolCallService {
      protected override executeOne(
        call: InstanceType<LlmModule["ToolCallBlock"]>,
        abortSignal: AbortSignal,
        steerSignal: AbortSignal,
      ) {
        if (call.id === "dispatch-failed") throw new Error("dispatch failed");
        return super.executeOne(call, abortSignal, steerSignal);
      }
    }
    try {
      opened.root.provide(toolCallModule.ToolCallService, ScopedToolCalls);
      const tools = opened.root.get(toolCallModule.ToolCallService);
      opened.root.setup(() => {
        toolCallSetups.useToolCallBatchDedupHook();
        toolCallSetups.useToolCallDeclarationsHook();
        toolCallSetups.useToolCallExecuteHook();
        tools.useTool(
          toolCallModule.functionTool({
            name: "unavailable",
            description: "Check an external resource before running",
            parameters: z.object({}).refine(() => {
              throw new Error("resource unavailable");
            }),
            execute: () => {
              calls.push("unavailable");
              return [llm.TextBlock.create({ text: "unexpected" })];
            },
          }),
        );
        tools.useTool(
          toolCallModule.functionTool({
            name: "ready",
            description: "Return the current status",
            parameters: z.object({}),
            execute: () => {
              calls.push("ready");
              return [llm.TextBlock.create({ text: "ready" })];
            },
          }),
        );
      });
      opened.mock.enqueue(
        {
          toolCalls: [
            { id: "failed", name: "unavailable", arguments: {} },
            { id: "dispatch-failed", name: "ready", arguments: {} },
            { id: "succeeded", name: "ready", arguments: {} },
          ],
        },
        "done",
      );
      opened.context.pending.messages.push(user("Check both tools"));

      while (opened.loop.shouldSend()) await opened.loop.run();
      expect(calls).toEqual(["ready"]);
      expect(opened.mock.requests).toHaveLength(2);

      const results = opened.mock.requests[1]!.request.messages.filter(
        (message) => message instanceof llm.ToolResultMessage,
      );
      expect(
        results.map(({ toolCallId, isError, content }) => ({
          id: toolCallId,
          isError,
          text: llm.extractText(content),
        })),
      ).toEqual([
        { id: "failed", isError: true, text: "resource unavailable" },
        { id: "dispatch-failed", isError: true, text: "dispatch failed" },
        { id: "succeeded", isError: false, text: "ready" },
      ]);
    } finally {
      opened.root.dispose();
    }
  });

  it("composes scoped mock middleware around the scripted reply", async () => {
    const opened = await createScope();
    const middlewareScope = opened.root.createChild();
    try {
      middlewareScope.run(() => {
        opened.mock.use(async (context, next) => {
          context.text("outer ");
          await next();
          return " outer";
        });
        opened.mock.use(async (context, next) => {
          context.text("inner ");
          await next();
          return " inner";
        });
      });
      const selection = opened.root.get(modelSelection.ModelSelectionService);
      const stream = () => selection.stream({ messages: [user("go")] }).result();
      opened.mock.enqueue("reply", "next");
      const first = stream();
      middlewareScope.dispose();
      expect(llm.extractText((await first).message.content)).toBe("outer inner reply inner outer");
      expect(llm.extractText((await stream()).message.content)).toBe("next");
    } finally {
      opened.root.dispose();
    }
  });

  it("closes a provider stream that delivers a late chunk after cancellation", async () => {
    const opened = await createScope();
    const reading = Promise.withResolvers<void>();
    const deliver = Promise.withResolvers<void>();
    const published: string[] = [];
    let closed = false;
    let resultReads = 0;
    const models = opened.mock.models;
    class LateProvider extends modelProvider.ModelProvider {
      readonly models = models;

      override setupModel(modelId: string) {
        di.useServices([
          [
            modelApi.ModelService,
            di.createDescriptor(modelProvider.DelegatingModelService, modelId, {
              models,
              stream: () => this.stream(),
            }),
          ],
        ]);
      }

      stream() {
        return {
          async *[Symbol.asyncIterator]() {
            try {
              reading.resolve();
              await deliver.promise;
              yield llm.TextDeltaChunk.create({ index: 0, delta: "late" });
            } finally {
              closed = true;
            }
          },
          async result(): Promise<never> {
            resultReads += 1;
            throw new Error("No final response for the canceled stream");
          },
        };
      }
    }

    let running: ReturnType<typeof opened.loop.run> | undefined;
    try {
      const manager = opened.root.get(modelProvider.ModelProviderManager);
      manager.providers.get("mock")!.provide(modelProvider.ModelProvider, LateProvider);
      opened.root.run(() =>
        opened.loop.hooks.streamChunk.use((chunk, next) => {
          if (chunk instanceof llm.TextDeltaChunk) published.push(chunk.delta);
          return next();
        }),
      );

      const input = user("Cancel while reading");
      opened.context.pending.messages.push(input);
      running = opened.loop.run();
      const readingStarted = await Promise.race([
        reading.promise.then(() => true),
        running.then(() => false),
      ]);
      expect(readingStarted).toBe(true);
      opened.loop.abort(llm.AbortedErrorInfo.create({}));
      deliver.resolve();

      await running;
      expect(closed).toBe(true);
      expect(published).toEqual([]);
      expect(resultReads).toBe(0);
      expect(pendingText(opened.context)).toEqual([]);
      expect(opened.context.pending.messages.map(({ id }) => id)).toContain(input.id);
      expect(opened.context.pending.index).toBe(0);
    } finally {
      deliver.resolve();
      await running?.catch(() => {});
      opened.root.dispose();
    }
  });

  it("skips model dispatch when reading the transformed payload cancels the run", async () => {
    const opened = await createScope();
    const transforming = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    let running: ReturnType<typeof opened.loop.run> | undefined;
    try {
      opened.root.run(() =>
        opened.loop.hooks.batchMessages.use(async (messages, next) => {
          const result = await next(messages);
          transforming.resolve();
          await resume.promise;
          opened.loop.abort(llm.AbortedErrorInfo.create({}));
          return result;
        }),
      );
      const input = user("Cancel during model request preparation");
      opened.context.pending.messages.push(input);
      running = opened.loop.run();
      const entered = await Promise.race([
        transforming.promise.then(() => true),
        running.then(() => false),
      ]);
      expect(entered).toBe(true);
      resume.resolve();

      await running;
      expect(opened.mock.requests).toHaveLength(0);
      expect(opened.context.pending.messages.map(({ id }) => id)).toContain(input.id);
      expect(opened.context.pending.index).toBe(0);
    } finally {
      resume.resolve();
      await running?.catch(() => {});
      opened.root.dispose();
    }
  });

  it("removes the partial assistant message and restores the user input when aborted mid-stream", async () => {
    const opened = await createScope();
    try {
      let aborted = false;
      opened.root.run(() =>
        opened.loop.hooks.streamChunk.use(async (_chunk, next) => {
          await next();
          if (!aborted) {
            aborted = true;
            opened.loop.abort(llm.AbortedErrorInfo.create({}));
          }
        }),
      );
      opened.mock.enqueue({ text: "abcdef" });
      opened.context.pending.messages.push(user("cancel me"));

      await opened.loop.run();
      expect(aborted).toBe(true);
      expect(pendingText(opened.context)).toEqual([]);
      expect(
        opened.context.pending.messages
          .filter((message) => message instanceof llm.UserMessage)
          .map((message) =>
            llm.extractText((message as InstanceType<LlmModule["ContentMessage"]>).content),
          ),
      ).toEqual(["cancel me"]);
      expect(opened.context.pending.index).toBe(0);
    } finally {
      opened.root.dispose();
    }
  });
});
