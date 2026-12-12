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
      const { ChatTranscriptService } = await modules.load<typeof import("../../packages/chat-transcript/src/index.ts")>("/packages/chat-transcript/src/index.ts");
      const { Context } = await modules.load<typeof import("../../packages/context/src/index.ts")>("/packages/context/src/index.ts");
      sessionScope.get(Context).pending.messages.push(llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "hello" })] }));
      const events = [];
      for await (const event of sessionScope.get(ChatTranscriptService).subscribe()) {
        if (event.type === "run_end") break;
        events.push(event);
      }
      expect(events.filter((event) => event.type === "error")).toEqual([]);
      expect(events).toContainEqual({
        type: "chunk",
        chunk: { $variants: ["core:llm:chunk-text-delta"], index: 0, delta: "Codex reply" },
      });
    } finally {
      root.dispose();
    }
  } finally {
    vi.unstubAllEnvs();
    await modules.close();
  }
});
