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
    const [web, chat, di, llm, models, mock] = await Promise.all([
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
    ]);
    const { SessionManager } = await modules.load<
      typeof import("../../packages/session-manager/src/index.ts")
    >("/packages/session-manager/src/index.ts");
    const scope = web.createServerScope();
    const gate = new mock.MockGate();
    try {
      const provider = scope.get(models.ModelProviderManager).createProviderScope("mock");
      provider.provide(
        (await modules.load<typeof import("../../packages/model-provider/src/index.ts")>("/packages/model-provider/src/index.ts")).ModelProvider,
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
      const { ChatControlService } = await modules.load<typeof import("../../packages/chat-control/src/index.ts")>("/packages/chat-control/src/index.ts");
      const { ChatTranscriptService } = await modules.load<typeof import("../../packages/chat-transcript/src/index.ts")>("/packages/chat-transcript/src/index.ts");
      const chatControl = sessionScope.get(ChatControlService);
      const transcript = sessionScope.get(ChatTranscriptService);
      const { Context } = await modules.load<typeof import("../../packages/context/src/index.ts")>("/packages/context/src/index.ts");
      sessionScope.get(Context).pending.messages.push(
          llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "Go" })] }),
        );
      const events = transcript.subscribe()[Symbol.asyncIterator]();
      const next = async () => {
        for (let step = await events.next(); ; step = await events.next()) {
          if (step.done || step.value.type !== "chunk") return step;
          if (step.value.chunk.$variants.includes("core:llm:chunk-text-delta")) return step;
        }
      };
      const textDelta = (delta: string) => ({
        done: false,
        value: { type: "chunk", chunk: { $variants: ["core:llm:chunk-text-delta"], index: 0, delta } },
      });
      try {
        expect((await next()).value).toMatchObject({ type: "message" });
        expect(await next()).toEqual(textDelta("first"));
        await gate.arrived;
        const { ChatTranscriptService } = await modules.load<
          typeof import("../../packages/chat-transcript/src/index.ts")
        >("/packages/chat-transcript/src/index.ts");
        const page = await sessionScope.get(ChatTranscriptService).loadMessages();
        const partial = page.messages
          .map((message) => llm.Message.deserialize(message))
          .find((message) => message instanceof llm.AssistantMessage);
        expect(partial && llm.extractText(partial.content)).toBe("first");

        gate.release();
        expect(await next()).toEqual(textDelta(" second"));
        expect((await next()).value).toMatchObject({ type: "message" });
        expect((await next()).value).toMatchObject({ type: "run_end" });
      } finally {
        chatControl.abort();
        gate.release();
        while (true) {
          const next = await events.next();
          if (next.done || next.value.type === "run_end") break;
        }
      }
    } finally {
      scope.dispose();
    }
  } finally {
    vi.unstubAllEnvs();
    await modules.close();
  }
});
