import { expect, it } from "vite-plus/test";
import { brand } from "@harness/brand";
import { z } from "zod";
import * as web from "../../apps/web/src/server/scope.ts";
import * as presets from "../../packages/agent-preset/src/index.ts";
import { ChatControlService } from "../../packages/chat-control/src/index.ts";
import { ChatTranscriptService } from "../../packages/chat-transcript/src/index.ts";
import { Context } from "../../packages/context/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as llm from "../../packages/llm/src/index.ts";
import * as mock from "../../packages/mock-llm/src/index.ts";
import * as models from "../../packages/model-provider/src/index.ts";
import { sessionModelIdField } from "../../packages/model-selection/src/index.ts";
import { SessionDigestStore } from "../../packages/session-digest/src/index.ts";
import { SessionManager } from "../../packages/session-manager/src/index.ts";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import { sessionTitleField, sessionTitleSourceField } from "../../packages/session-title/src/types.ts";
import * as tools from "../../packages/tool-call/src/index.ts";
import * as toolSetups from "../../packages/tool-call/src/setups.ts";
import { stubServerEnv } from "../helpers/test-lifecycle.ts";

it("keeps finished tool output callbacks out of later chat runs", async () => {
  stubServerEnv();
  const scope = web.createServerScope();
  const gate = new mock.MockGate();
  const saved: { report?: (delta: string) => void } = {};
  try {
    class ToolOutputPreset extends presets.AgentPreset {
      readonly id = "tool-output-fixture" as presets.AgentPresetId;
      readonly name = "Tool output fixture";
      readonly description = "Tool output fixture";
      readonly icon = presets.DEFAULT_AGENT_PRESET_ICON;

      override setup(): void {
        toolSetups.useToolCallDeclarationsHook();
        toolSetups.useToolCallBatchDedupHook();
        toolSetups.useToolCallExecuteHook();
        di.inject(tools.ToolCallService).useTool(tools.ZodToolDefinition.create({
          name: "report_progress",
          description: "Report progress",
          parameters: z.object({}),
          execute: (_input, ctx) => {
            saved.report = ctx.reportOutput;
            ctx.reportOutput?.("while running");
            return llm.ToolResultMessage.create({
              toolCallId: ctx.callId,
              toolName: ctx.toolName,
              content: [llm.TextBlock.create({ text: "Done" })],
            });
          },
        }));
      }
    }
    const preset = ToolOutputPreset.create();
    scope.run(() => di.inject(presets.AgentPresetRegistry).usePreset(preset));

    const provider = scope.get(models.ModelProviderManager).createProviderScope("mock");
    provider.provide(models.ModelProvider, di.createDescriptor(mock.ScriptedMockLlmProvider));
    const scripted = provider.get(models.ModelProvider) as InstanceType<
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
      const digest = scope.get(SessionDigestStore).get(sessionId);
      digest.set(presets.sessionPresetField, preset);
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
});
