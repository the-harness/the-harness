import { expect, it, vi } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("completes a turn with the Codex preset in the web server", async () => {
  const modules = await createHarnessModules();
  vi.stubEnv("HARNESS_CHAT_DB", ":memory:");
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  try {
    const [web, chat, di, llm, models, mock, catalog, sessions] = await Promise.all([
      modules.load<typeof import("../../apps/web/src/server/scope.ts")>("/apps/web/src/server/scope.ts"),
      modules.load<typeof import("../../packages/chat-session/src/index.ts")>("/packages/chat-session/src/index.ts"),
      modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
      modules.load<typeof import("../../packages/model-provider/src/index.ts")>("/packages/model-provider/src/index.ts"),
      modules.load<typeof import("../../packages/mock-llm/src/index.ts")>("/packages/mock-llm/src/index.ts"),
      modules.load<typeof import("../../packages/session-catalog/src/index.ts")>("/packages/session-catalog/src/index.ts"),
      modules.load<typeof import("../../packages/session-manager/src/index.ts")>("/packages/session-manager/src/index.ts"),
    ]);
    const root = web.createServerScope();
    try {
      root.get(models.ModelProviderManager).create({ id: "mock" }).provide(
        llm.LlmProvider,
        di.createDescriptor(mock.ScriptedMockLlmProvider, () => "Codex reply"),
      );
      const sessionCatalog = root.get(catalog.SessionCatalog);
      sessionCatalog.create({ id: "codex", workspaceId: "default", modelId: "mock", presetId: "codex" });
      sessionCatalog.rename("codex", "Codex");
      const session = root.get(sessions.SessionManager).get("codex")!.get(chat.ChatSession);
      session.pending.items.push(llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "hello" })] }));
      const events = await Array.fromAsync(session.stream({ modelId: "mock" }));
      expect(events.filter((event) => event.type === "error")).toEqual([]);
      expect(events).toContainEqual({ type: "chunk", chunk: { type: "text_delta", delta: "Codex reply" } });
    } finally {
      root.dispose();
    }
  } finally {
    vi.unstubAllEnvs();
    await modules.close();
  }
});
