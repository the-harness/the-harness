import { expect, it, vi } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";
import { serverCalls } from "../helpers/server-calls.ts";
import { createOwnerMeta } from "../helpers/access.ts";

it("releases title generation with the session after its chat turn has finished", async () => {
  const modules = await createHarnessModules();
  const ownerMeta = await createOwnerMeta(modules.load);
  vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
  vi.stubEnv("DEEPSEEK_API_KEY", undefined);
  try {
    const [web, chat, di, llm, models, mock, transport, sessions, digests] = await Promise.all([
      modules.load<typeof import("../../apps/web/src/server/scope.ts")>("/apps/web/src/server/scope.ts"),
      modules.load<typeof import("../../packages/chat-control/src/index.ts")>("/packages/chat-control/src/index.ts"),
      modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
      modules.load<typeof import("../../packages/model-provider/src/index.ts")>("/packages/model-provider/src/index.ts"),
      modules.load<typeof import("../../packages/mock-llm/src/index.ts")>("/packages/mock-llm/src/index.ts"),
      modules.load<typeof import("../../packages/transport/src/index.ts")>("/packages/transport/src/index.ts"),
      modules.load<typeof import("../../packages/session-manager/src/index.ts")>("/packages/session-manager/src/index.ts"),
      modules.load<typeof import("../../packages/session-digest/src/index.ts")>("/packages/session-digest/src/index.ts"),
    ]);

    const root = web.createServerScope();
    const gate = new mock.MockGate();
    try {
      let titleSignal: AbortSignal | undefined;
      const llmSystemPrompt = await modules.load<typeof import("../../packages/llm-system-prompt/src/index.ts")>("/packages/llm-system-prompt/src/index.ts");
      root.get(models.ModelProviderManager).createProviderScope("mock").provide(
        (await modules.load<typeof import("../../packages/model-provider/src/index.ts")>("/packages/model-provider/src/index.ts")).ModelProvider,
        di.createDescriptor(mock.ScriptedMockLlmProvider, async (ctx) => {
          const systemPrompt = llmSystemPrompt.projectSystemPrompt(ctx.request.messages, false).systemPrompt;
          if (!systemPrompt?.startsWith("Generate a concise, single-line title")) return "Done";
          titleSignal = ctx.signal;
          await gate.wait(ctx.signal);
          return "Generated title";
        }),
      );

      const id = "reused-id";
      const requests = serverCalls(root.get(transport.ServerTransport), ownerMeta);
      const create = () => requests.handleCall("sessions.create", [], { id, workspaceId: "default" });
      const remove = () => requests.handleCall("sessions.remove", [], { id });
      const rename = (target: string, title: string) =>
        requests.handleCall("session-title.rename", [], { id: target, title });
      const send = async (text: string) => {
        const sessionScope = root.get(sessions.SessionManager).sessions.get(id)?.scope!;
        const { Context } = await modules.load<typeof import("../../packages/context/src/index.ts")>("/packages/context/src/index.ts");
        const ended = sessionScope.get(chat.ChatControlService).waitForIdle();
        sessionScope.get(Context).pending.push(
          llm.UserMessage.create({
            content: [llm.TextBlock.create({ text })],
          }),
        );
        await ended;
      };

      const { sessionTitleField } = await modules.load<
        typeof import("../../packages/session-title/src/index.ts")
      >("/packages/session-title/src/index.ts");
      const titleOf = (target: string) =>
        root.get(digests.SessionDigestStore).digests.get(target)?.get(sessionTitleField);
      await create();
      await send("Prepare the first report");
      expect(titleOf(id)).toBe("Prepare the first report");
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
      expect(titleOf(id)).toBe("New title");

      await remove();
      await create();
      await send("New draft");
      expect(titleOf(id)).toBe("New draft");
    } finally {
      gate.release();
      root.dispose();
    }
  } finally {
    vi.unstubAllEnvs();
    await modules.close();
  }
});
