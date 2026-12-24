import { expect, it, vi } from "vite-plus/test";
import { brand } from "@harness/brand";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("keeps the partial assistant message readable while chat is forwarding model chunks", async () => {
  const modules = await createHarnessModules();
  vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
  vi.stubEnv("DEEPSEEK_API_KEY", undefined);
  try {
    const [web, di, llm, models, mock] = await Promise.all([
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
    ]);
    const { SessionManager } = await modules.load<
      typeof import("../../packages/session-manager/src/index.ts")
    >("/packages/session-manager/src/index.ts");
    const scope = web.createServerScope();
    const gate = new mock.MockGate();
    try {
      const provider = scope.get(models.ModelProviderManager).createProviderScope("mock");
      provider.provide(
        (
          await modules.load<typeof import("../../packages/model-provider/src/index.ts")>(
            "/packages/model-provider/src/index.ts",
          )
        ).ModelProvider,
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
      const { ChatControlService } = await modules.load<
        typeof import("../../packages/chat-control/src/index.ts")
      >("/packages/chat-control/src/index.ts");
      const { ChatTranscriptService } = await modules.load<
        typeof import("../../packages/chat-transcript/src/index.ts")
      >("/packages/chat-transcript/src/index.ts");
      const chatTranscriptTypes = await modules.load<
        typeof import("../../packages/chat-transcript/src/types.ts")
      >("/packages/chat-transcript/src/types.ts");
      const { Context } = await modules.load<typeof import("../../packages/context/src/index.ts")>(
        "/packages/context/src/index.ts",
      );
      const { isInFlightDraft } = await modules.load<
        typeof import("../../packages/agent-loop/src/index.ts")
      >("/packages/agent-loop/src/index.ts");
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
  } finally {
    vi.unstubAllEnvs();
    await modules.close();
  }
});
