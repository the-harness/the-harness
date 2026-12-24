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
    const [web, di, llm, models, mock, presets, tools, toolSetups] = await Promise.all([
      modules.load<typeof import("../../apps/web/src/server/scope.ts")>(
        "/apps/web/src/server/scope.ts",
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
    const { ChatControlService } = await modules.load<
      typeof import("../../packages/chat-control/src/index.ts")
    >("/packages/chat-control/src/index.ts");
    const { ChatTranscriptService } = await modules.load<
      typeof import("../../packages/chat-transcript/src/index.ts")
    >("/packages/chat-transcript/src/index.ts");
    const { Context } = await modules.load<typeof import("../../packages/context/src/index.ts")>(
      "/packages/context/src/index.ts",
    );
    const scope = web.createServerScope();
    const gate = new mock.MockGate();
    const saved: { report?: (delta: string) => void } = {};
    try {
      class ToolOutputPreset extends presets.AgentPreset {
        readonly id = "tool-output-fixture";
        readonly name = "Tool output fixture";
        readonly description = "Tool output fixture";
        readonly icon = presets.DEFAULT_AGENT_PRESET_ICON;

        override setup(): void {
          toolSetups.useToolCallDeclarationsHook();
          toolSetups.useToolCallBatchDedupHook();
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
        },
        "First run finished",
        async (ctx) => {
          await gate.wait(ctx.signal);
          return "Second run finished";
        },
      );

      const sessionId = brand<SessionId>("tool-output-lifetime");

      await scope.get(SessionManager).create({ id: sessionId });
      const sessionScope = scope.get(SessionManager).sessions.get(sessionId)?.scope!;
      {
        const { SessionDigestStore } = await modules.load<
          typeof import("../../packages/session-digest/src/index.ts")
        >("/packages/session-digest/src/index.ts");
        const { sessionPresetField } = await modules.load<
          typeof import("../../packages/agent-preset/src/index.ts")
        >("/packages/agent-preset/src/index.ts");
        const { sessionModelIdField } = await modules.load<
          typeof import("../../packages/model-selection/src/index.ts")
        >("/packages/model-selection/src/index.ts");
        const { sessionTitleField, sessionTitleSourceField } = await modules.load<
          typeof import("../../packages/session-title/src/types.ts")
        >("/packages/session-title/src/types.ts");
        const digest = scope.get(SessionDigestStore).get(sessionId);
        digest.set(sessionPresetField, preset);
        digest.set(sessionModelIdField, "mock");
        digest.set(sessionTitleField, "Tool output lifetime");
        digest.set(sessionTitleSourceField, "custom");
      }
      await sessionScope.ready();
      expect(sessionScope.get(tools.ToolCallService).tools.map((tool) => tool.name)).toContain(
        "report_progress",
      );
      const chatControl = sessionScope.get(ChatControlService);
      const transcript = sessionScope.get(ChatTranscriptService);
      const context = sessionScope.get(Context);
      const start = (text: string) => {
        const abort = new AbortController();
        const raws: string[] = [];
        const collecting = (async () => {
          for await (const raw of transcript.subscribe(abort.signal)) raws.push(JSON.stringify(raw));
        })();
        const ended = chatControl.waitForIdle();
        context.pending.push(
          llm.UserMessage.create({
            content: [llm.TextBlock.create({ text })],
          }),
        );
        return {
          ended,
          raws,
          stop: async () => {
            abort.abort();
            await collecting;
          },
        };
      };

      const first = start("Run the tool");
      await first.ended;
      await expect.poll(() => first.raws.join("\n")).toContain("First run finished");
      await first.stop();
      expect(first.raws.join("\n")).not.toContain("while running");
      expect(first.raws.join("\n")).toContain("Done");
      expect(saved.report).toBeTypeOf("function");

      const second = start("Continue");
      try {
        const entered = await Promise.race([
          gate.arrived.then(() => true),
          second.ended.then(() => false),
        ]);
        expect(entered).toBe(true);
        saved.report?.("late output");
        gate.release();
        await second.ended;
        await expect.poll(() => second.raws.join("\n")).toContain("Second run finished");
        await second.stop();
        expect(second.raws.join("\n")).not.toContain("late output");
      } finally {
        gate.release();
        await second.ended;
        await second.stop();
      }
    } finally {
      scope.dispose();
    }
  } finally {
    vi.unstubAllEnvs();
    await modules.close();
  }
});
