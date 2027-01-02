import { brand } from "@harness/brand";
import type { ModelId, ModelProviderId } from "@harness/model";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vite-plus/test";
import { z } from "zod";
import * as agentLoop from "../../packages/agent-loop/src/index.ts";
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

let tempDir: string;

beforeAll(() => {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  tempDir = mkdtempSync(join(artifacts, "tool-call-recovery-"));
});

afterAll(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

async function openScope(
  dbPath: string,
  registerTools: (tools: toolCallModule.ToolCallService) => void = () => {},
) {
  const scope = di.Scope.createRoot({ id: "tool-call-recovery" });
  scope.provideAll([
    di.createDescriptor(sqlite.SqliteService, { path: dbPath }),
    linkedTree.LinkedTree,
    contextModule.Context,
    modelProvider.ModelProviderManager,
    modelSelection.ModelSelectionService,
    toolCallModule.ToolCallService,
    modelInputModule.ModelInput, agentLoop.AgentLoop,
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
    mock: providerScope.get(modelProvider.ModelProvider) as mockLlm.ScriptedMockLlmProvider,
    sqliteService: scope.get(sqlite.SqliteService),
  };
}

function toolResultId(message: llm.Message): string | undefined {
  return message instanceof llm.ToolResultMessage ? String(message.toolCallId) : undefined;
}

it("persists completed results while siblings run and closes the interrupted calls on recovery", async () => {
  const dbPath = join(tempDir, "mid-tool.db");
  const gate = new mockLlm.MockGate();
  const writer = await openScope(dbPath, (tools) => {
    tools.useTool(
      toolCallModule.ZodToolDefinition.create({
        name: "slow",
        description: "Waits for the gate",
        parameters: z.object({}),
        execute: async (_input, ctx) => {
          await gate.wait();
          return llm.ToolResultMessage.create({
            toolCallId: ctx.callId,
            toolName: ctx.toolName,
            content: [llm.TextBlock.create({ text: "slow done" })],
          });
        },
      }),
    );
    tools.useTool(
      toolCallModule.ZodToolDefinition.create({
        name: "fast",
        description: "Returns immediately",
        parameters: z.object({}),
        execute: (_input, ctx) =>
          llm.ToolResultMessage.create({
            toolCallId: ctx.callId,
            toolName: ctx.toolName,
            content: [llm.TextBlock.create({ text: "fast done" })],
          }),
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
      (message): message is llm.ToolResultMessage =>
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
      (message): message is llm.ToolResultMessage =>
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
