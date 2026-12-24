import { brand } from "@harness/brand";
import type { ModelId, ModelProviderId } from "@harness/model";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import type { ToolOutputChunk } from "../../packages/tool-call/src/index.ts";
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
type ToolCallModule = typeof import("../../packages/tool-call/src/index.ts");
type ToolCallSetupsModule = typeof import("../../packages/tool-call/src/setups.ts");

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

const echoTool = {
  name: "echo",
  description: "Echo the input",
  parameters: z.object({ text: z.string() }),
  execute: ({ text }: { text: string }) => [llm.TextBlock.create({ text: `echo:${text}` })],
};

async function batchMessages(
  context: InstanceType<ContextModule["Context"]>,
): Promise<Array<InstanceType<LlmModule["Message"]>>> {
  const messages: Array<InstanceType<LlmModule["Message"]>> = [];
  for await (const { message } of context.readBackward()) {
    messages.push(message);
  }
  return messages.reverse();
}

async function createScope() {
  const root = di.Scope.createRoot({ id: "tool-loop" });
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
  root.setup(() => {
    toolCallSetups.useToolCallDeclarationsHook();
    toolCallSetups.useToolCallBatchDedupHook();
    toolCallSetups.useToolCallExecuteHook();
    root.get(toolCallModule.ToolCallService).useTool(toolCallModule.functionTool(echoTool));
  });
  return {
    root,
    context: root.get(contextModule.Context),
    loop: root.get(agentLoop.AgentLoop),
    tools: root.get(toolCallModule.ToolCallService),
    mock: providerScope.get(modelProvider.ModelProvider) as InstanceType<
      MockLlmModule["ScriptedMockLlmProvider"]
    >,
  };
}

describe("agent loop tool execution", () => {
  it("executes a model tool call, feeds the result back and declares the tool in the request", async () => {
    const opened = await createScope();
    try {
      opened.mock.enqueue({
        toolCalls: [{ id: "call-1", name: "echo", arguments: { text: "hi" } }],
      });
      opened.mock.enqueue({ text: "done" });
      opened.context.pending.push(
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "run" })] }),
      );

      while (opened.loop.shouldSend()) await opened.loop.run();
      expect(opened.mock.requests).toHaveLength(2);
      const firstMessages = opened.mock.requests[0]!.request.messages;
      expect(
        firstMessages
          .filter(
            (message): message is InstanceType<ToolCallModule["AddToolMessage"]> =>
              message instanceof toolCallModule.AddToolMessage,
          )
          .map((message) => message.tool.name),
      ).toEqual(["echo"]);
      expect(
        firstMessages
          .filter((message) => message instanceof llm.UserMessage)
          .map((message) =>
            llm.extractText((message as InstanceType<LlmModule["ContentMessage"]>).content),
          ),
      ).toEqual(["run"]);

      const secondMessages = opened.mock.requests[1]!.request.messages;
      const assistant = secondMessages.find(
        (message) => message instanceof llm.AssistantMessage,
      ) as InstanceType<LlmModule["AssistantMessage"]> | undefined;
      const result = secondMessages.find((message) => message instanceof llm.ToolResultMessage) as
        | InstanceType<LlmModule["ToolResultMessage"]>
        | undefined;
      expect(assistant?.content).toHaveLength(1);
      expect(assistant?.content[0]).toBeInstanceOf(llm.ToolCallBlock);
      expect(result).toMatchObject({ toolCallId: "call-1", toolName: "echo", isError: false });
      expect(llm.extractText(result!.content)).toBe("echo:hi");

      const committed = await batchMessages(opened.context);
      const committedResults = committed
        .filter((message) => message instanceof llm.ToolResultMessage)
        .map((message) =>
          llm.extractText((message as InstanceType<LlmModule["ContentMessage"]>).content),
        );
      expect(committedResults).toEqual(["echo:hi"]);
      const final = opened.context.head;
      expect(final).toBeInstanceOf(llm.AssistantMessage);
      expect(llm.extractText((final as InstanceType<LlmModule["AssistantMessage"]>).content)).toBe(
        "done",
      );
      expect(opened.context.pending).toEqual([]);
    } finally {
      opened.root.dispose();
    }
  });

  it("turns unknown tools and invalid arguments into error results without stopping the loop", async () => {
    const opened = await createScope();
    try {
      opened.mock.enqueue({
        toolCalls: [
          { id: "missing-1", name: "missing", arguments: {} },
          { id: "bad-1", name: "echo", arguments: { text: 42 } },
        ],
      });
      opened.mock.enqueue({ text: "recovered" });
      opened.context.pending.push(
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "go" })] }),
      );

      while (opened.loop.shouldSend()) await opened.loop.run();
      const results = (await batchMessages(opened.context)).filter(
        (message): message is InstanceType<LlmModule["ToolResultMessage"]> =>
          message instanceof llm.ToolResultMessage,
      );
      expect(results).toHaveLength(2);
      expect(results.every((result) => result.isError)).toBe(true);
      expect(llm.extractText(results[0]!.content)).toContain("Tool missing not found");
      expect(llm.extractText(results[1]!.content)).toContain("invalid tool arguments");
      const final = opened.context.head;
      expect(final).toBeInstanceOf(llm.AssistantMessage);
      expect(llm.extractText((final as InstanceType<LlmModule["ContentMessage"]>).content)).toBe(
        "recovered",
      );
    } finally {
      opened.root.dispose();
    }
  });

  it("aborts a running tool call when the scope that registered the tool is disposed", async () => {
    const opened = await createScope();
    const database = opened.root.get(sqlite.SqliteService);
    const plugin = opened.root.createChild();
    const started = Promise.withResolvers<void>();
    let running: Promise<void> | undefined;
    plugin.run(() => {
      opened.tools.useTool(
        toolCallModule.functionTool({
          name: "wait",
          description: "Wait until aborted",
          parameters: z.object({}),
          execute: (_input, { abortSignal }) => {
            started.resolve();
            return new Promise((_resolve, reject) => {
              abortSignal.addEventListener("abort", () => reject(abortSignal.reason), {
                once: true,
              });
            });
          },
        }),
      );
    });

    try {
      opened.mock.enqueue(
        { toolCalls: [{ id: "wait-call", name: "wait", arguments: {} }] },
        "done",
      );
      opened.context.pending.push(
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "run" })] }),
      );
      running = (async () => {
        while (opened.loop.shouldSend()) await opened.loop.run();
      })();
      await started.promise;
      plugin.dispose();

      await running;
      const result = (await batchMessages(opened.context)).find(
        (message): message is InstanceType<LlmModule["ToolResultMessage"]> =>
          message instanceof llm.ToolResultMessage && message.toolCallId === "wait-call",
      );
      expect(result?.isError).toBe(true);
      expect(llm.extractText(result!.content)).toBe("Tool wait was unloaded");
      expect(
        opened.mock.requests
          .at(-1)
          ?.request.messages.some(
            (message) =>
              message instanceof toolCallModule.RemoveToolMessage && message.toolName === "wait",
          ),
      ).toBe(true);
    } finally {
      await running?.catch(() => {});
      opened.root.dispose();
      await database.close();
    }
  });

  it("keeps a published tool result when the tool reuses its output array", async () => {
    const opened = await createScope();
    const database = opened.root.get(sqlite.SqliteService);
    const published = Promise.withResolvers<InstanceType<LlmModule["ToolResultMessage"]>>();
    const resume = Promise.withResolvers<void>();
    const executedCalls: string[] = [];
    const outputChunks: ToolOutputChunk[] = [];
    let reportOutput: ((delta: string) => void) | undefined;
    let running: Promise<void> | undefined;
    try {
      const text = llm.TextBlock.create({ text: "published answer" });
      const image = llm.ImageBlock.create({ mimeType: "image/png", fileId: "tool-image" });
      const output = [text, image];
      const isResult = (
        message: InstanceType<LlmModule["Message"]>,
      ): message is InstanceType<LlmModule["ToolResultMessage"]> =>
        message instanceof llm.ToolResultMessage && message.toolCallId === "reuse-output";
      opened.root.run(() => {
        opened.tools.hooks.execute.use(({ call }, next) => {
          executedCalls.push(call.id);
          return next();
        });
        opened.tools.hooks.streamOutput.use((chunk, next) => {
          outputChunks.push(chunk);
          next();
        });
        opened.tools.useTool(
          toolCallModule.functionTool({
            name: "reusable",
            description: "Return a tool result",
            parameters: z.object({}),
            async execute(_input, context) {
              reportOutput = context.reportOutput;
              reportOutput?.("in progress");
              return output;
            },
          }),
        );
        opened.loop.hooks.handleOutput.use(async (_input, next) => {
          const result = opened.context.pending.find(isResult);
          if (result) {
            published.resolve(result);
            await resume.promise;
          }
          await next();
        });
      });
      opened.mock.enqueue({ toolCalls: [{ id: "reuse-output", name: "reusable" }] }, "done");
      opened.context.pending.push(
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "run" })] }),
      );

      running = (async () => {
        while (opened.loop.shouldSend()) await opened.loop.run();
      })();
      const result = await Promise.race([
        published.promise,
        running.then(() => {
          throw new Error("The agent loop did not publish its tool result");
        }),
      ]);
      reportOutput?.("already finished");
      expect(executedCalls).toEqual(["reuse-output"]);
      expect(outputChunks).toEqual([{ callId: "reuse-output", delta: "in progress" }]);
      output.splice(0, output.length, llm.TextBlock.create({ text: "buffer reused" }));
      expect(result.content).toHaveLength(2);
      expect(result.content[0]).toBe(text);
      expect(result.content[1]).toBe(image);
      resume.resolve();

      await running;
      const nextResult = opened.mock.requests[1]!.request.messages.find(isResult);
      expect(llm.extractText(nextResult!.content)).toBe("published answer");
      expect(nextResult!.content[1]).toBeInstanceOf(llm.ImageBlock);
      expect(nextResult!.content[1]).toMatchObject({ fileId: "tool-image" });
    } finally {
      resume.resolve();
      await running?.catch(() => {});
      opened.root.dispose();
      await database.close();
    }
  });
});
