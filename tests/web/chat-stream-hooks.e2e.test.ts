import { expect, it } from "vite-plus/test";
import { brand } from "@harness/brand";
import * as web from "../../apps/web/src/server/scope.ts";
import { isInFlightDraft } from "../../packages/agent-loop/src/index.ts";
import { ChatControlService } from "../../packages/chat-control/src/index.ts";
import { ChatTranscriptService } from "../../packages/chat-transcript/src/index.ts";
import * as chatTranscriptTypes from "../../packages/chat-transcript/src/types.ts";
import { Context } from "../../packages/context/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as llm from "../../packages/llm/src/index.ts";
import * as mock from "../../packages/mock-llm/src/index.ts";
import * as models from "../../packages/model-provider/src/index.ts";
import { SessionManager } from "../../packages/session-manager/src/index.ts";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import { stubServerEnv } from "../helpers/test-lifecycle.ts";

it("keeps the partial assistant message readable while chat is forwarding model chunks", async () => {
  stubServerEnv();
  const scope = web.createServerScope();
  const gate = new mock.MockGate();
  try {
    const provider = scope.get(models.ModelProviderManager).createProviderScope("mock");
    provider.provide(
      models.ModelProvider,
      di.createDescriptor(mock.ScriptedMockLlmProvider, async (ctx) => {
        ctx.text("first");
        await ctx.flush();
        await gate.wait(ctx.signal);
        return " second";
      }),
    );

    const sessionId = brand<SessionId>("stream-hook");

    await scope.get(SessionManager).create({ id: sessionId, workspaceId: "default" });
    const sessionScope = scope.get(SessionManager).sessions.get(sessionId)?.scope!;
    const chatControl = sessionScope.get(ChatControlService);
    const transcript = sessionScope.get(ChatTranscriptService);
    const context = sessionScope.get(Context);

    const texts: string[] = [];
    const abort = new AbortController();
    const collected = (async () => {
      for await (const raw of transcript.subscribe(abort.signal)) {
        const event = chatTranscriptTypes.ChatTranscriptEvent.deserialize(raw);
        if (!(event instanceof chatTranscriptTypes.ChatTranscriptUpdate)) continue;
        for (const entry of event.messages) {
          if (entry.message instanceof llm.AssistantMessage) {
            texts.push(llm.extractText(entry.message.content));
          }
        }
      }
    })();
    try {
      const ended = chatControl.waitForIdle();
      context.pending.push(
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "Go" })] }),
      );
      await gate.arrived;

      // The partial reply stays pending as an in-flight draft and reaches the transcript as the tail.
      await expect.poll(() => texts).toContain("first");
      const partial = context.pending.find((message) => isInFlightDraft(message));
      expect(partial).toBeInstanceOf(llm.AssistantMessage);
      expect(llm.extractText((partial as InstanceType<typeof llm.AssistantMessage>).content)).toBe(
        "first",
      );
      expect(context.pending).toContain(partial);
      expect(context.head).not.toBe(partial);

      gate.release();
      await ended;
      const final = context.head;
      expect(final).toBeInstanceOf(llm.AssistantMessage);
      expect(llm.extractText((final as InstanceType<typeof llm.AssistantMessage>).content)).toBe(
        "first second",
      );
      await expect.poll(() => texts).toContain("first second");
    } finally {
      abort.abort();
      await collected;
      chatControl.abort();
      gate.release();
    }
  } finally {
    scope.dispose();
  }
});
