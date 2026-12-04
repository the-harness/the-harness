import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import type { Message as LlmMessage } from "../../packages/llm/src/message.ts";
import type { ToolExecutionContext, ToolOutput } from "../../packages/tool-call/src/index.ts";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type AgentLoopModule = typeof import("../../packages/agent-loop/src/index.ts");
type CompactionModule = typeof import("../../packages/pi-compaction/src/index.ts");
type ContextModule = typeof import("../../packages/context/src/index.ts");
type ContextSizeModule = typeof import("../../packages/context-size/src/index.ts");
type DiModule = typeof import("../../packages/di/src/index.ts");
type LinkedTreeModule = typeof import("../../packages/linked-tree/src/index.ts");
type LlmModule = typeof import("../../packages/llm/src/index.ts");
type MockLlmModule = typeof import("../../packages/mock-llm/src/index.ts");
type ModelProviderModule = typeof import("../../packages/model-provider/src/index.ts");
type ModelSelectionModule = typeof import("../../packages/model-selection/src/index.ts");
type SqliteModule = typeof import("../../packages/sqlite/src/index.ts");
type ToolCallModule = typeof import("../../packages/tool-call/src/index.ts");

let harness: HarnessModules;
let agentLoop: AgentLoopModule;
let compactionModule: CompactionModule;
let contextModule: ContextModule;
let contextSize: ContextSizeModule;
let di: DiModule;
let linkedTree: LinkedTreeModule;
let llm: LlmModule;
let mockLlm: MockLlmModule;
let modelProvider: ModelProviderModule;
let modelSelection: ModelSelectionModule;
let sqlite: SqliteModule;
let toolCallModule: ToolCallModule;

beforeAll(async () => {
  harness = await createHarnessModules();
  [
    agentLoop,
    compactionModule,
    contextModule,
    contextSize,
    di,
    linkedTree,
    llm,
    mockLlm,
    modelProvider,
    modelSelection,
    sqlite,
    toolCallModule,
  ] = await Promise.all([
    harness.load<AgentLoopModule>("/packages/agent-loop/src/index.ts"),
    harness.load<CompactionModule>("/packages/pi-compaction/src/index.ts"),
    harness.load<ContextModule>("/packages/context/src/index.ts"),
    harness.load<ContextSizeModule>("/packages/context-size/src/index.ts"),
    harness.load<DiModule>("/packages/di/src/index.ts"),
    harness.load<LinkedTreeModule>("/packages/linked-tree/src/index.ts"),
    harness.load<LlmModule>("/packages/llm/src/index.ts"),
    harness.load<MockLlmModule>("/packages/mock-llm/src/index.ts"),
    harness.load<ModelProviderModule>("/packages/model-provider/src/index.ts"),
    harness.load<ModelSelectionModule>("/packages/model-selection/src/index.ts"),
    harness.load<SqliteModule>("/packages/sqlite/src/index.ts"),
    harness.load<ToolCallModule>("/packages/tool-call/src/index.ts"),
  ]);
});

afterAll(async () => {
  await harness.close();
});

interface ScopeOptions {
  readonly register?: (service: InstanceType<ToolCallModule["ToolCallService"]>) => void;
}

function createScope(options: ScopeOptions = {}) {
  const root = di.createRootScope();
  root.provideAll([
    di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
    linkedTree.LinkedTree,
    di.createDescriptor(contextModule.Context, { id: "tool-call" }),
    modelProvider.ModelProviderManager,
    llm.LlmService,
    di.createDescriptor(modelSelection.ModelSelectionService, {
      provider: "mock",
      model: "mock-model",
    }),
    contextSize.ContextSizeService,
    compactionModule.PiCompactionService,
    toolCallModule.ToolCallService,
    agentLoop.AgentLoop,
  ]);
  const providerScope = root.get(modelProvider.ModelProviderManager).create({ id: "mock" });
  providerScope.provide(
    llm.LlmProvider,
    di.createDescriptor(mockLlm.ScriptedMockLlmProvider, {
      providerId: "mock",
      models: [{ id: "mock-model", name: "Mock", provider: "mock" }],
    }),
  );
  root.run(() => {
    toolCallModule.useToolCall();
    toolCallModule.useToolCallCompaction();
    options.register?.(root.get(toolCallModule.ToolCallService));
  });
  return Object.assign(root, {
    mock: providerScope.get(llm.LlmProvider) as InstanceType<
      MockLlmModule["ScriptedMockLlmProvider"]
    >,
  });
}

function useTool<TParameters extends z.ZodType>(
  service: InstanceType<ToolCallModule["ToolCallService"]>,
  definition: {
    readonly name: string;
    readonly description: string;
    readonly parameters: TParameters;
    execute(input: z.infer<TParameters>, ctx: ToolExecutionContext): ToolOutput;
  },
): void {
  service.useTool(toolCallModule.functionTool(definition));
}

function text(value: string) {
  return [llm.TextBlock.create({ text: value })];
}

function messageText(message: LlmMessage): string {
  return llm.extractText((message as InstanceType<LlmModule["ContentMessage"]>).content);
}

function user(text: string) {
  return llm.UserMessage.create({ content: [llm.TextBlock.create({ text })] });
}

function toolCall(id: string, name: string, args: Record<string, unknown>) {
  return llm.ToolCallBlock.create({ id, name, arguments: JSON.stringify(args) });
}

function textOf(result: InstanceType<LlmModule["ToolResultMessage"]>): string {
  return llm.extractText(result.content);
}

const echoTool = {
  name: "echo",
  description: "Echo the input",
  parameters: z.object({ text: z.string() }),
  execute: ({ text: value }: { text: string }) => text(`done:${value}`),
};

const echoDeclaration = () =>
  llm.FunctionToolDeclaration.create({
    name: echoTool.name,
    description: echoTool.description,
    parameters: z.toJSONSchema(echoTool.parameters) as Record<string, unknown>,
  });

describe("ToolCallService", () => {
  it("registers tools as supplementary context and removes them on scope disposal", async () => {
    const scope = createScope();
    const context = scope.get(contextModule.Context);
    const service = scope.get(toolCallModule.ToolCallService);
    const loop = scope.get(agentLoop.AgentLoop);
    const owner = scope.createChild();
    try {
      owner.run(() => {
        useTool(service, echoTool);
        useTool(service, {
          name: "alpha",
          description: "first",
          parameters: z.object({}),
          execute: () => text("alpha"),
        });
        useTool(service, {
          name: "beta",
          description: "second",
          parameters: z.object({}),
          execute: () => text("beta"),
        });
      });
      expect(service.tools.map((tool) => tool.name)).toEqual(["echo", "alpha", "beta"]);
      expect(() => owner.run(() => useTool(service, echoTool))).toThrow(
        "tool 'echo' is already registered",
      );

      await loop.hooks.transformContext.run(undefined, async () => ({ messages: [] }));
      const added = [...context.pending];
      expect(added.map((message) => message.constructor.name)).toEqual([
        "AddToolMessage",
        "AddToolMessage",
        "AddToolMessage",
      ]);
      for (const message of added) {
        expect(message.meta.get(agentLoop.SupplementaryField)).toBe(true);
      }

      owner.dispose();
      expect(service.tools).toEqual([]);
      await loop.hooks.transformContext.run(undefined, async () => ({ messages: added }));
      expect(context.pending.slice(3).map((message) => message.constructor.name)).toEqual([
        "RemoveToolMessage",
        "RemoveToolMessage",
        "RemoveToolMessage",
      ]);
      expect(() => useTool(service, echoTool)).toThrow(
        "ToolCallService.useTool() must be called within an active EffectScope",
      );
    } finally {
      scope.dispose();
    }
  });

  it("executes tool calls end-to-end and feeds results back into the loop", async () => {
    const executions: unknown[] = [];
    const scope = createScope({
      register: (service) =>
        useTool(service, {
          ...echoTool,
          execute: (input, ctx) => {
            executions.push({ input, callId: ctx.callId });
            return text(`done:${input.text}`);
          },
        }),
    });
    try {
      const context = scope.get(contextModule.Context);
      const loop = scope.get(agentLoop.AgentLoop);
      scope.mock.enqueue(
        {
          toolCalls: [{ id: "call_1", name: "echo", arguments: { text: "hi" } }],
          stopReason: "tool_calls",
        },
        { text: "final" },
      );
      context.pending.push(user("run"));

      const reason = await loop.run();

      expect(reason).toBe("completed");
      expect(executions).toEqual([{ input: { text: "hi" }, callId: "call_1" }]);
      const requests = scope.mock.requests.map((entry) => entry.request);
      expect(requests).toHaveLength(2);
      expect(requests[0]!.tools).toEqual([echoDeclaration()]);
      const [, assistant, result] = requests[1]!.messages;
      expect(messageText(requests[1]!.messages[0]!)).toBe("run");
      expect(assistant).toBeInstanceOf(llm.AssistantMessage);
      expect((assistant as InstanceType<LlmModule["AssistantMessage"]>).content).toEqual([
        toolCall("call_1", "echo", { text: "hi" }),
      ]);
      expect(result).toBeInstanceOf(llm.ToolResultMessage);
      expect(result).toMatchObject({ toolCallId: "call_1", toolName: "echo", isError: false });
      expect(messageText(result!)).toBe("done:hi");
      const final = context.pending.find((message) => message instanceof llm.AssistantMessage);
      expect(messageText(final!)).toBe("final");
    } finally {
      scope.dispose();
    }
  });

  it("turns unknown tools, invalid arguments, thrown errors and aborts into error results", async () => {
    const scope = createScope({
      register: (service) => {
        useTool(service, echoTool);
        useTool(service, {
          name: "content",
          description: "returns blocks",
          parameters: z.object({}),
          execute: () => text("block result"),
        });
        useTool(service, {
          name: "throws",
          description: "throws",
          parameters: z.object({}),
          execute: () => {
            throw new Error("tool exploded");
          },
        });
      },
    });
    try {
      const service = scope.get(toolCallModule.ToolCallService);
      const results = await service.execute([
        toolCall("unknown", "missing", {}),
        llm.ToolCallBlock.create({ id: "bad-json", name: "echo", arguments: "{bad" }),
        toolCall("bad-schema", "echo", { text: 1 }),
        toolCall("throw", "throws", {}),
        toolCall("blocks", "content", {}),
      ]);

      expect(results.map((result) => result.isError)).toEqual([true, true, true, true, false]);
      expect(textOf(results[0]!)).toBe("Tool missing not found");
      expect(textOf(results[1]!)).toContain("invalid tool arguments");
      expect(textOf(results[2]!)).toContain("invalid tool arguments");
      expect(textOf(results[3]!)).toBe("tool exploded");
      expect(results[4]!.content).toEqual(text("block result"));
      expect(results.map((result) => result.toolCallId)).toEqual([
        "unknown",
        "bad-json",
        "bad-schema",
        "throw",
        "blocks",
      ]);

      const aborted = new AbortController();
      aborted.abort();
      const [abortedResult] = await service.execute(
        [toolCall("aborted", "echo", { text: "no" })],
        { abortSignal: aborted.signal },
      );
      expect(abortedResult!.isError).toBe(true);
      expect(textOf(abortedResult!)).toBe("Operation aborted");
    } finally {
      scope.dispose();
    }
  });

  it("deduplicates add/remove tool messages in one batch", () => {
    const scope = createScope({
      register: (service) => useTool(service, echoTool),
    });
    try {
      const context = scope.get(contextModule.Context);
      const add = toolCallModule.AddToolMessage.create({ tool: echoDeclaration(), content: [] });
      const remove = toolCallModule.RemoveToolMessage.create({ toolName: "echo", content: [] });

      context.pending.push(add, remove);
      const batch = context.batch();

      expect(batch.messages).toEqual([]);
    } finally {
      scope.dispose();
    }
  });

  it("removes tool messages from the payload and injects sorted active tools", async () => {
    const scope = createScope({
      register: (service) => {
        useTool(service, {
          name: "alpha",
          description: "first",
          parameters: z.object({}),
          execute: () => text("alpha"),
        });
        useTool(service, echoTool);
      },
    });
    try {
      const loop = scope.get(agentLoop.AgentLoop);
      const service = scope.get(toolCallModule.ToolCallService);
      const declarations = service.tools.map((tool) => tool.declaration());
      const addEcho = toolCallModule.AddToolMessage.create({
        tool: declarations.find((tool) => tool.name === "echo")!,
        content: [],
      });
      const addAlpha = toolCallModule.AddToolMessage.create({
        tool: declarations.find((tool) => tool.name === "alpha")!,
        content: [],
      });
      const remove = toolCallModule.RemoveToolMessage.create({ toolName: "missing", content: [] });
      const payload = await loop.hooks.transformContext.run(undefined, async () => ({
        systemPrompt: "system",
        messages: [addEcho, addAlpha, remove, user("hello")],
      }));

      expect(payload.messages).toHaveLength(1);
      expect(payload.messages[0]).toBeInstanceOf(llm.UserMessage);
      expect(payload.tools?.map((tool) => tool.name)).toEqual(["alpha", "echo"]);
    } finally {
      scope.dispose();
    }
  });

  it("reorders tool results directly after their assistant call", async () => {
    const scope = createScope();
    try {
      const loop = scope.get(agentLoop.AgentLoop);
      const callA = toolCall("a", "echo", { text: "a" });
      const callB = toolCall("b", "echo", { text: "b" });
      const assistant = llm.AssistantMessage.create({
        provider: "local",
        model: "chat",
        content: [callA, callB],
      });
      const resultB = llm.ToolResultMessage.create({
        toolCallId: "b",
        toolName: "echo",
        content: [llm.TextBlock.create({ text: "b" })],
      });
      const resultA = llm.ToolResultMessage.create({
        toolCallId: "a",
        toolName: "echo",
        content: [llm.TextBlock.create({ text: "a" })],
      });

      const next = user("next");
      const payload = await loop.hooks.transformContext.run(undefined, async () => ({
        messages: [assistant, resultB, resultA, next],
      }));

      const payloadNext = payload.messages[3]!;
      expect(payload.messages[0]).toBe(assistant);
      expect(payload.messages[1]).toBe(resultA);
      expect(payload.messages[2]).toBe(resultB);
      expect(payloadNext).toBeInstanceOf(llm.UserMessage);
      expect(messageText(payloadNext)).toBe("next");
    } finally {
      scope.dispose();
    }
  });

  it("folds tool definitions around compaction and keeps active tools", async () => {
    const scope = createScope({
      register: (service) => useTool(service, echoTool),
    });
    try {
      const compaction = scope.get(compactionModule.PiCompactionService);
      const add = toolCallModule.AddToolMessage.create({
        tool: echoDeclaration(),
        content: [],
      });
      const remove = toolCallModule.RemoveToolMessage.create({
        toolName: "other",
        content: [],
      });
      const summary = llm.UserMessage.create({
        content: [llm.TextBlock.create({ text: "summary" })],
      });
      let seen: readonly LlmMessage[] = [];

      const result = await compaction.hooks.compact.run(
        { messages: [add, user("kept"), remove], throughIndex: 2 },
        async (input) => {
          seen = input.messages;
          return [summary];
        },
      );

      expect(seen).toHaveLength(1);
      expect(seen[0]).toBeInstanceOf(llm.UserMessage);
      expect(messageText(seen[0]!)).toBe("kept");
      expect(result).toHaveLength(2);
      expect(result[0]).toBe(summary);
      expect(result[1]).toBe(add);
    } finally {
      scope.dispose();
    }
  });
});
