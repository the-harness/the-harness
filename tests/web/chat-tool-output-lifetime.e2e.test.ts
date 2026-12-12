import { expect, it, vi } from "vite-plus/test";
import { brand } from "@harness/brand";
import { z } from "zod";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("keeps finished tool output callbacks out of later chat runs", async () => {
  const modules = await createHarnessModules();
  vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
  vi.stubEnv("DEEPSEEK_API_KEY", undefined);
  try {
    const [web, chat, di, llm, models, mock, presets, tools, toolSetups] = await Promise.all([
      modules.load<typeof import("../../apps/web/src/server/scope.ts")>(
        "/apps/web/src/server/scope.ts",
      ),
      modules.load<typeof import("../../packages/chat-control/src/index.ts")>(
        "/packages/chat-control/src/index.ts",
      ),
      modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
      modules.load<typeof import("../../packages/model-provider/src/index.ts")>(
        "/packages/model-provider/src/index.ts",
      ),
      modules.load<typeof import("../../packages/mock-llm/src/index.ts")>(
        "/packages/mock-llm/src/index.ts",
      ),
      modules.load<typeof import("../../packages/agent-preset/src/index.ts")>(
        "/packages/agent-preset/src/index.ts",
      ),
      modules.load<typeof import("../../packages/tool-call/src/index.ts")>(
        "/packages/tool-call/src/index.ts",
      ),
      modules.load<typeof import("../../packages/tool-call/src/setups.ts")>(
        "/packages/tool-call/src/setups.ts",
      ),
    ]);
    const { SessionManager } = await modules.load<
      typeof import("../../packages/session-manager/src/index.ts")
    >("/packages/session-manager/src/index.ts");
    const scope = web.createServerScope();
    const gate = new mock.MockGate();
    const saved: { report?: (delta: string) => void } = {};
    try {
      class ToolOutputPreset extends presets.AgentPreset {
        readonly id = "tool-output-fixture";
        readonly name = "Tool output fixture";

        override setup(): void {
          toolSetups.useToolCallBatchDedupHook();
          toolSetups.useToolCallDeclarationsHook();
          toolSetups.useToolCallExecuteHook();
          di.inject(tools.ToolCallService).useTool(tools.functionTool({
            name: "report_progress",
            description: "Report progress",
            parameters: z.object({}),
            execute: (_input, { reportOutput }) => {
              saved.report = reportOutput;
              reportOutput?.("while running");
              return [llm.TextBlock.create({ text: "Done" })];
            },
          }));
        }
      }
      const preset = new ToolOutputPreset();
      scope.run(() => di.inject(presets.AgentPresetRegistry).usePreset(preset));

      const provider = scope.get(models.ModelProviderManager).createProviderScope("mock");
      provider.provide((await modules.load<typeof import("../../packages/model-provider/src/index.ts")>("/packages/model-provider/src/index.ts")).ModelProvider, di.createDescriptor(mock.ScriptedMockLlmProvider));
      const scripted = provider.get((await modules.load<typeof import("../../packages/model-provider/src/index.ts")>("/packages/model-provider/src/index.ts")).ModelProvider) as InstanceType<
        typeof mock.ScriptedMockLlmProvider
      >;
      scripted.enqueue(
        {
          toolCalls: [{ id: "first-call", name: "report_progress", arguments: {} }],
          stopReason: "tool_calls",
        },
        "First run finished",
        async (ctx) => {
          await gate.wait(ctx.signal);
          return "Second run finished";
        },
      );

      const sessionId = brand<SessionId>("tool-output-lifetime");

      await scope.get(SessionManager).create({ id: sessionId, workspaceId: "default", modelId: "mock", presetId: preset.id, title: "Tool output lifetime" });
      const sessionScope = scope.get(SessionManager).sessions.get(sessionId)?.scope!;
      const { ChatTranscriptService } = await modules.load<typeof import("../../packages/chat-transcript/src/index.ts")>("/packages/chat-transcript/src/index.ts");
      const { Context } = await modules.load<typeof import("../../packages/context/src/index.ts")>("/packages/context/src/index.ts");
      const start = async (text: string) => {
        sessionScope.get(Context).pending.messages.push(
            llm.UserMessage.create({ content: [llm.TextBlock.create({ text })] }),
          );
        const events = [];
        for await (const event of sessionScope.get(ChatTranscriptService).subscribe()) {
          if (event.type === "run_end") break;
          events.push(event);
        }
        return events;
      };

      const first = await start("Run the tool");
      expect(first).toContainEqual({
        type: "tool_output",
        id: "first-call",
        delta: "while running",
      });
      expect(first).toContainEqual({
        type: "chunk",
        chunk: { $variants: ["core:llm:chunk-text-delta"], index: 0, delta: "First run finished" },
      });
      expect(saved.report).toBeTypeOf("function");

      const second = start("Continue");
      try {
        const entered = await Promise.race([
          gate.arrived.then(() => true),
          second.then(() => false),
        ]);
        expect(entered).toBe(true);
        saved.report?.("late output");
        gate.release();
        expect(
          (await second).filter(
            (event) => event.type === "chunk" && event.chunk.$variants.includes("core:llm:chunk-text-delta"),
          ),
        ).toEqual([
          {
            type: "chunk",
            chunk: { $variants: ["core:llm:chunk-text-delta"], index: 0, delta: "Second run finished" },
          },
        ]);
      } finally {
        gate.release();
        await second;
      }
    } finally {
      scope.dispose();
    }
  } finally {
    vi.unstubAllEnvs();
    await modules.close();
  }
});
