import { brand } from "@harness/brand";
import type { ModelId, ModelProviderId } from "@harness/model";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vite-plus/test";
import { z } from "zod";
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
let tempDir: string;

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
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  tempDir = mkdtempSync(join(artifacts, "tool-call-recovery-"));
});

afterAll(async () => {
  rmSync(tempDir, { recursive: true, force: true });
  await harness.close();
});

async function openScope(
  dbPath: string,
  registerTools: (tools: InstanceType<ToolCallModule["ToolCallService"]>) => void = () => {},
) {
  const scope = di.Scope.createRoot({ id: "tool-call-recovery" });
  scope.provideAll([
    di.createDescriptor(sqlite.SqliteService, { path: dbPath }),
    linkedTree.LinkedTree,
    contextModule.Context,
    modelProvider.ModelProviderManager,
    modelSelection.ModelSelectionService,
    toolCallModule.ToolCallService,
    agentLoop.AgentLoop,
  ]);
  await scope.ready();
  scope.get(modelSelection.ModelSelectionService).select(brand<ModelId>("mock-model"));
  const providerScope = scope
    .get(modelProvider.ModelProviderManager)
    .createProviderScope(brand<ModelProviderId>("mock"));
  providerScope.provide(
    modelProvider.ModelProvider,
    di.createDescriptor(mockLlm.ScriptedMockLlmProvider, {
      providerId: brand<ModelProviderId>("mock"),
      models: [{ id: "mock-model", name: "Mock", provider: "mock" }],
    }),
  );
  scope.setup(() => {
    toolCallSetups.useToolCallDeclarationsHook();
    toolCallSetups.useToolCallBatchDedupHook();
    toolCallSetups.useToolCallExecuteHook();
    registerTools(scope.get(toolCallModule.ToolCallService));
  });
  return {
    scope,
    context: scope.get(contextModule.Context),
    loop: scope.get(agentLoop.AgentLoop),
    mock: providerScope.get(modelProvider.ModelProvider) as InstanceType<
      MockLlmModule["ScriptedMockLlmProvider"]
    >,
    sqliteService: scope.get(sqlite.SqliteService),
  };
}

function toolResultId(message: InstanceType<LlmModule["Message"]>): string | undefined {
  return message instanceof llm.ToolResultMessage ? String(message.toolCallId) : undefined;
}

it("persists completed results while siblings run and closes the interrupted calls on recovery", async () => {
  const dbPath = join(tempDir, "mid-tool.db");
  const gate = new mockLlm.MockGate();
  const writer = await openScope(dbPath, (tools) => {
    tools.useTool(
      toolCallModule.functionTool({
        name: "slow",
        description: "Waits for the gate",
        parameters: z.object({}),
        execute: async () => {
          await gate.wait();
          return [llm.TextBlock.create({ text: "slow done" })];
        },
      }),
    );
    tools.useTool(
      toolCallModule.functionTool({
        name: "fast",
        description: "Returns immediately",
        parameters: z.object({}),
        execute: () => [llm.TextBlock.create({ text: "fast done" })],
      }),
    );
  });
  try {
    writer.mock.enqueue({
      toolCalls: [
        { id: "slow-1", name: "slow", arguments: {} },
        { id: "fast-1", name: "fast", arguments: {} },
      ],
    });
    writer.context.pending.push(
      llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "run" })] }),
    );
    void writer.loop.run().catch(() => {});
    await gate.arrived;
    await expect
      .poll(() => writer.context.pending.some((message) => toolResultId(message) === "fast-1"))
      .toBe(true);
    expect(writer.context.pending.some((message) => toolResultId(message) === "slow-1")).toBe(false);
    await writer.sqliteService.flush();
    await writer.sqliteService.close();
  } finally {
    gate.release();
    writer.scope.dispose();
  }

  const reader = await openScope(dbPath);
  try {
    expect(reader.context.head).toBeInstanceOf(llm.AssistantMessage);
    expect(reader.context.pending.map(toolResultId)).toEqual(["fast-1"]);
    const fast = reader.context.pending.find(
      (message): message is InstanceType<LlmModule["ToolResultMessage"]> =>
        message instanceof llm.ToolResultMessage,
    )!;
    expect(fast.isError).toBe(false);
    expect(llm.extractText(fast.content)).toBe("fast done");

    reader.mock.enqueue({ text: "done" });
    reader.context.pending.push(
      llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "next" })] }),
    );
    await reader.loop.run();

    const request = reader.mock.requests[0]!.request.messages;
    const results = request.filter(
      (message): message is InstanceType<LlmModule["ToolResultMessage"]> =>
        message instanceof llm.ToolResultMessage,
    );
    expect(results.map((result) => String(result.toolCallId)).sort()).toEqual(["fast-1", "slow-1"]);
    const slow = results.find((result) => String(result.toolCallId) === "slow-1")!;
    expect(slow.isError).toBe(true);
    expect(slow.toolName).toBe("slow");
    expect(reader.context.pending).toEqual([]);
    expect(reader.loop.shouldSend()).toBe(false);
  } finally {
    await reader.sqliteService.close();
    reader.scope.dispose();
  }
});
