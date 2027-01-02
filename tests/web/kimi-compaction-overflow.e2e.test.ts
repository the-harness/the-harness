import { expect, it, vi } from "vite-plus/test";
import { brand } from "@harness/brand";
import * as web from "../../apps/web/src/server/scope.ts";
import * as chat from "../../packages/chat-control/src/index.ts";
import { Context } from "../../packages/context/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as llm from "../../packages/llm/src/index.ts";
import * as mock from "../../packages/mock-llm/src/index.ts";
import * as models from "../../packages/model-provider/src/index.ts";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import { createPresetSession } from "../helpers/preset-session.ts";
import { stubServerEnv } from "../helpers/test-lifecycle.ts";

// Tool declarations reach the model as AddToolMessage entries, not request.tools.
function declaresTools(request: { readonly messages: readonly object[] }): boolean {
  return request.messages.some((message) => message.constructor.name === "AddToolMessage");
}

it("shrinks the summarization request when it overflows", async () => {
  stubServerEnv({ HARNESS_MOCK_LLM: "0" });
  const root = web.createServerScope();
  const sessionId = brand<SessionId>("kimi-compaction-overflow");
  const sessionScope = await createPresetSession(root, sessionId, "kimi-coding-agent");
  let steps = 0;
  let compactionRequests = 0;
  let firstCompactionSize = 0;
  let secondCompactionSize = 0;
  const provider = root.get(models.ModelProviderManager).createProviderScope("mock");
  provider.provide(
    models.ModelProvider,
    di.createDescriptor(mock.ScriptedMockLlmProvider, {
      defaultContextWindow: 2_000,
      handler: (ctx) => {
      const instruction = ctx.request.messages.at(-1);
      const isCompaction =
        instruction !== undefined &&
        instruction instanceof llm.ContentMessage &&
        llm.extractText(instruction.content).startsWith("You are about to run out of context");
      if (isCompaction) {
        compactionRequests += 1;
        const size = ctx.request.messages.length;
        if (compactionRequests === 2) {
          firstCompactionSize = size;
          ctx.fail("prompt is too long: context window exceeded");
        }
        if (compactionRequests === 3) secondCompactionSize = size;
        return "The compacted summary after shrinking.";
      }
      if (!declaresTools(ctx.request)) return "Summary of the probe task.";
      if (steps++ < 8) {
        ctx.toolCall("Bash", { command: `printf 'step-${String(steps)}'` });
        return "";
      }
      return "Done";
      },
    }),
  );
  try {
    const ended = sessionScope.get(chat.ChatControlService).waitForIdle();
    sessionScope.get(Context).pending.push(
      llm.UserMessage.create({
        content: [llm.TextBlock.create({ text: `Probe compaction overflow ${"beta ".repeat(20_000)}` })],
      }),
    );
    await ended;
    // Threshold compaction is started from a hook after the step and is not awaited by the run.
    await vi.waitFor(() => expect(compactionRequests).toBeGreaterThan(1), { timeout: 5_000 });
    expect(secondCompactionSize).toBeGreaterThan(1);
    expect(secondCompactionSize).toBeLessThan(firstCompactionSize);
  } finally {
    root.dispose();
  }
});
