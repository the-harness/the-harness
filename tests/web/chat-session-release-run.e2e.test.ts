import { expect, it, vi } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("releasing a session during a run with queued messages does not start the next run", async () => {
  const modules = await createHarnessModules();
  vi.stubEnv("HARNESS_CHAT_DB", ":memory:");
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
  vi.stubEnv("DEEPSEEK_API_KEY", undefined);
  const rejections: unknown[] = [];
  const onRejection = (reason: unknown) => rejections.push(reason);
  process.on("unhandledRejection", onRejection);
  try {
    const [web, chat, di, llm, models, mock, sessions] = await Promise.all([
      modules.load<typeof import("../../apps/web/src/server/scope.ts")>(
        "/apps/web/src/server/scope.ts",
      ),
      modules.load<typeof import("../../packages/chat-session/src/index.ts")>(
        "/packages/chat-session/src/index.ts",
      ),
      modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
      modules.load<typeof import("../../packages/model-provider/src/index.ts")>(
        "/packages/model-provider/src/index.ts",
      ),
      modules.load<typeof import("../../packages/mock-llm/src/index.ts")>(
        "/packages/mock-llm/src/index.ts",
      ),
      modules.load<typeof import("../../packages/session-manager/src/index.ts")>(
        "/packages/session-manager/src/index.ts",
      ),
    ]);
    const scope = web.createServerScope();
    const gate = new mock.MockGate();
    try {
      const provider = scope.get(models.ProviderManager).create({ id: "mock" });
      provider.provide(llm.LlmProvider, di.createDescriptor(mock.ScriptedMockLlmProvider));
      const scripted = provider.get(llm.LlmProvider) as InstanceType<
        typeof mock.ScriptedMockLlmProvider
      >;
      scripted.enqueue(
        async () => {
          await gate.wait();
          return "First run finished";
        },
        "Queued run finished",
      );

      const sessionId = "released-during-run";
      const manager = scope.get(sessions.SessionManager);
      const session = manager.acquire(sessionId).get(chat.ChatSession);
      const message = (text: string) =>
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text })] });
      session.pending.items.push(message("Start"));
      session.queue.items.push(message("Queued follow-up"));
      const events = Array.fromAsync(session.stream({ modelId: "mock" }));
      await gate.arrived;

      manager.release(sessionId);
      gate.release();
      await events;
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(rejections).toEqual([]);
    } finally {
      gate.release();
      scope.dispose();
    }
  } finally {
    process.off("unhandledRejection", onRejection);
    vi.unstubAllEnvs();
    await modules.close();
  }
});
