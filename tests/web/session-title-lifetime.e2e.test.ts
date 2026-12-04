import { expect, it, vi } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";
import { serverCalls } from "../helpers/server-calls.ts";

it("releases title generation with the session after its chat turn has finished", async () => {
  const modules = await createHarnessModules();
  vi.stubEnv("HARNESS_CHAT_DB", ":memory:");
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
  vi.stubEnv("DEEPSEEK_API_KEY", undefined);
  try {
    const [web, chat, di, llm, models, mock, transport, sessions, catalog, digests] = await Promise.all([
      modules.load<typeof import("../../apps/web/src/server/scope.ts")>("/apps/web/src/server/scope.ts"),
      modules.load<typeof import("../../packages/chat-session/src/index.ts")>("/packages/chat-session/src/index.ts"),
      modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
      modules.load<typeof import("../../packages/model-provider/src/index.ts")>("/packages/model-provider/src/index.ts"),
      modules.load<typeof import("../../packages/mock-llm/src/index.ts")>("/packages/mock-llm/src/index.ts"),
      modules.load<typeof import("../../packages/transport/src/index.ts")>("/packages/transport/src/index.ts"),
      modules.load<typeof import("../../packages/session-manager/src/index.ts")>("/packages/session-manager/src/index.ts"),
      modules.load<typeof import("../../packages/session-catalog/src/index.ts")>("/packages/session-catalog/src/index.ts"),
      modules.load<typeof import("../../packages/session-digest/src/index.ts")>("/packages/session-digest/src/index.ts"),
    ]);

    const root = web.createServerScope();
    const gate = new mock.MockGate();
    try {
      let titleSignal: AbortSignal | undefined;
      root.get(models.ModelProviderManager).create({ id: "mock" }).provide(
        llm.LlmProvider,
        di.createDescriptor(mock.ScriptedMockLlmProvider, async (ctx) => {
          if (!ctx.request.systemPrompt?.startsWith("Generate a concise, single-line title")) return "Done";
          titleSignal = ctx.signal;
          await gate.wait(ctx.signal);
          return "Generated title";
        }),
      );

      const id = "reused-id";
      const requests = serverCalls(root.get(transport.ServerTransport));
      const create = () => requests.handleCall("sessions.create", [], { id, workspaceId: "default" });
      const remove = () => requests.handleCall("sessions.remove", [], { id });
      const rename = (target: string, title: string) =>
        requests.handleCall("sessions.rename", [], { id: target, title });
      const send = async (text: string) => {
        const session = root.get(sessions.SessionManager).get(id)!.get(chat.ChatSession);
        session.pending.items.push(llm.UserMessage.create({ content: [llm.TextBlock.create({ text })] }));
        for await (const event of session.stream({ modelId: "mock" })) {
          expect(event.type).not.toBe("error");
        }
      };

      const summaries = root.get(catalog.SessionCatalog);
      await create();
      await send("Prepare the first report");
      expect(summaries.get(id)?.title).toBe("Prepare the first report");
      expect(titleSignal?.aborted).toBe(false);
      await remove();
      expect(titleSignal?.aborted).toBe(true);

      await rename("missing", "Late rename");
      expect(root.get(digests.SessionDigestStore).digests.has("missing")).toBe(false);
      await create();
      await send("Prepare the next report");
      expect(titleSignal?.aborted).toBe(false);
      await rename(id, " New title ");
      expect(titleSignal?.aborted).toBe(true);
      expect(summaries.get(id)?.title).toBe("New title");

      await remove();
      await create();
      await send("New draft");
      expect(summaries.get(id)?.title).toBe("New draft");
    } finally {
      gate.release();
      root.dispose();
    }
  } finally {
    vi.unstubAllEnvs();
    await modules.close();
  }
});
