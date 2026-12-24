import { expect, it, vi } from "vite-plus/test";
import { brand } from "@harness/brand";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("completes a turn with the Codex preset in the web server", async () => {
  const modules = await createHarnessModules();
  vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  try {
    const [web, chat, di, llm, models, mock, sessions] = await Promise.all([
      modules.load<typeof import("../../apps/web/src/server/scope.ts")>("/apps/web/src/server/scope.ts"),
      modules.load<typeof import("../../packages/chat-control/src/index.ts")>("/packages/chat-control/src/index.ts"),
      modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
      modules.load<typeof import("../../packages/model-provider/src/index.ts")>("/packages/model-provider/src/index.ts"),
      modules.load<typeof import("../../packages/mock-llm/src/index.ts")>("/packages/mock-llm/src/index.ts"),
      modules.load<typeof import("../../packages/session-manager/src/index.ts")>("/packages/session-manager/src/index.ts"),
    ]);
    const root = web.createServerScope();
    try {
      root.get(models.ModelProviderManager).createProviderScope("mock").provide(
        (await modules.load<typeof import("../../packages/model-provider/src/index.ts")>("/packages/model-provider/src/index.ts")).ModelProvider,
        di.createDescriptor(mock.ScriptedMockLlmProvider, () => "Codex reply"),
      );
      const sessionId = brand<SessionId>("codex");
      await root.get(sessions.SessionManager).create({
        id: sessionId,
        workspaceId: "default",
        modelId: "mock",
        presetId: "codex",
        title: "Codex",
      });
      const sessionScope = root.get(sessions.SessionManager).sessions.get(sessionId)?.scope!;
      const { Context } = await modules.load<typeof import("../../packages/context/src/index.ts")>("/packages/context/src/index.ts");
      const context = sessionScope.get(Context);
      const ended = sessionScope.get(chat.ChatControlService).waitForIdle();
      context.pending.push(llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "hello" })] }));
      expect((await ended)?.stopReason).toBe("completed");
      const head = context.head as InstanceType<typeof llm.AssistantMessage>;
      expect(head).toBeInstanceOf(llm.AssistantMessage);
      expect(llm.extractText(head.content)).toBe("Codex reply");
    } finally {
      root.dispose();
    }
  } finally {
    vi.unstubAllEnvs();
    await modules.close();
  }
});
