import { expect, it } from "vite-plus/test";
import { brand } from "@harness/brand";
import * as web from "../../apps/web/src/server/scope.ts";
import * as chat from "../../packages/chat-control/src/index.ts";
import { Context } from "../../packages/context/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as kimiCompaction from "../../packages/kimi-compaction/src/index.ts";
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

it("registers /compact and compacts the conversation on demand", async () => {
  stubServerEnv({ HARNESS_MOCK_LLM: "0" });
  const root = web.createServerScope();
  const sessionId = brand<SessionId>("kimi-compact-command");
  const sessionScope = await createPresetSession(root, sessionId, "kimi-coding-agent");
  const context = sessionScope.get(Context);
  let steps = 0;
  const provider = root.get(models.ModelProviderManager).createProviderScope("mock");
  provider.provide(
    models.ModelProvider,
    di.createDescriptor(mock.ScriptedMockLlmProvider, async (ctx) => {
      if (!declaresTools(ctx.request)) return "The compacted summary of the probe task.";
      if (steps++ < 2) {
        ctx.toolCall("Bash", { command: `printf 'step-${String(steps)}'` });
        return "";
      }
      return "Done";
    }),
  );
  const run = async (message: InstanceType<typeof llm.UserMessage>) => {
    const ended = sessionScope.get(chat.ChatControlService).waitForIdle();
    context.pending.push(message);
    await ended;
  };
  try {
    await run(llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "Probe" })] }));

    const scripted = provider.get(models.ModelProvider) as InstanceType<
      typeof mock.ScriptedMockLlmProvider
    >;
    const before = scripted.requests.length;
    await sessionScope.get(kimiCompaction.KimiCompactionService).compact(undefined, { reason: "manual" });
    // Manual compaction summarizes via a tool-free model call without advancing the agent loop.
    expect(scripted.requests.length).toBe(before + 1);

    await run(llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "Continue" })] }));
    const last = scripted.requests
      .filter((record) =>
        record.request.messages.some((message) => message.constructor.name === "AddToolMessage"),
      )
      .at(-1)!;
    const texts = last.request.messages.map((message) =>
      message instanceof llm.ContentMessage ? llm.extractText(message.content) : "",
    );
    expect(texts.some((text) => text.startsWith("The conversation so far has been compacted"))).toBe(
      true,
    );
  } finally {
    root.dispose();
  }
});
