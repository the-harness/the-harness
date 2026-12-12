import { afterAll, beforeAll, expect, it, vi } from "vite-plus/test";
import { brand } from "@harness/brand";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";

let modules: Awaited<ReturnType<typeof createHarnessModules>>;
let graph: Awaited<ReturnType<typeof loadGraph>>;

beforeAll(async () => {
  modules = await createHarnessModules();
  vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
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
    modules.load<typeof import("../../packages/session-manager/src/index.ts")>(
      "/packages/session-manager/src/index.ts",
    ),
  ]);
}

afterAll(async () => {
  vi.unstubAllEnvs();
  await modules?.close();
});

it("releasing a session during a run with queued messages does not start the next run", async () => {
  const [web, chat, di, llm, models, mock, sessions] = graph;
  const rejections: unknown[] = [];
  const onRejection = (reason: unknown) => rejections.push(reason);
  process.on("unhandledRejection", onRejection);
  try {
    const scope = web.createServerScope();
    const gate = new mock.MockGate();
    try {
      const provider = scope.get(models.ModelProviderManager).createProviderScope("mock");
      provider.provide((await modules.load<typeof import("../../packages/model-provider/src/index.ts")>("/packages/model-provider/src/index.ts")).ModelProvider, di.createDescriptor(mock.ScriptedMockLlmProvider));
      const scripted = provider.get((await modules.load<typeof import("../../packages/model-provider/src/index.ts")>("/packages/model-provider/src/index.ts")).ModelProvider) as InstanceType<
        typeof mock.ScriptedMockLlmProvider
      >;
      scripted.enqueue(
        async () => {
          await gate.wait();
          return "First run finished";
        },
        "Queued run finished",
      );

      const sessionId = brand<SessionId>("released-during-run");
      const manager = scope.get(sessions.SessionManager);
      await manager.create({ id: sessionId });
      const sessionScope = manager.sessions.get(sessionId)?.scope!;
      const { ChatControlService } = await modules.load<typeof import("../../packages/chat-control/src/index.ts")>("/packages/chat-control/src/index.ts");
      const { ChatTranscriptService } = await modules.load<typeof import("../../packages/chat-transcript/src/index.ts")>("/packages/chat-transcript/src/index.ts");
      const { Context } = await modules.load<typeof import("../../packages/context/src/index.ts")>("/packages/context/src/index.ts");
      const context = sessionScope.get(Context);
      const chatControl = sessionScope.get(ChatControlService);
      const transcript = sessionScope.get(ChatTranscriptService);
      const message = (text: string) =>
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text })] });
      chatControl.hooks.runEnd.use((_, next) => {
        next();
        context.pending.messages.push(message("Queued follow-up"));
      });
      context.pending.messages.push(message("Start"));
      const events = (async () => {
        const list = [];
        for await (const event of transcript.subscribe()) {
          if (event.type === "run_end") break;
          list.push(event);
        }
        return list;
      })();
      await gate.arrived;

      manager.remove(sessionId);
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
