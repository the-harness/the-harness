import { afterAll, beforeAll, expect, it, vi } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

let modules: Awaited<ReturnType<typeof createHarnessModules>>;
let graph: Awaited<ReturnType<typeof loadGraph>>;

beforeAll(async () => {
  modules = await createHarnessModules();
  vi.stubEnv("HARNESS_CHAT_DB", ":memory:");
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
  vi.stubEnv("DEEPSEEK_API_KEY", undefined);
  graph = await loadGraph();
}, 30_000);

function loadGraph() {
  return Promise.all([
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
    modules.load<typeof import("../../packages/session-catalog/src/index.ts")>(
      "/packages/session-catalog/src/index.ts",
    ),
  ]);
}

afterAll(async () => {
  vi.unstubAllEnvs();
  await modules?.close();
});

it("releasing a session during a run with queued messages does not start the next run", async () => {
  const [web, chat, di, llm, models, mock, sessions, catalog] = graph;
  const rejections: unknown[] = [];
  const onRejection = (reason: unknown) => rejections.push(reason);
  process.on("unhandledRejection", onRejection);
  try {
    const scope = web.createServerScope();
    const gate = new mock.MockGate();
    try {
      const provider = scope.get(models.ModelProviderManager).create({ id: "mock" });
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
      scope.get(catalog.SessionCatalog).create({ id: sessionId, workspaceId: "default" });
      const session = manager.get(sessionId)!.get(chat.ChatSession);
      const message = (text: string) =>
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text })] });
      session.pending.items.push(message("Start"));
      session.queue.items.push(message("Queued follow-up"));
      const events = Array.fromAsync(session.stream({ modelId: "mock" }));
      await gate.arrived;

      scope.get(catalog.SessionCatalog).remove(sessionId);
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
  }
});
