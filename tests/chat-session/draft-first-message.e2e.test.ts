import { expect, it, vi } from "vite-plus/test";
import * as web from "../../apps/web/src/server/scope.ts";
import * as chat from "../../packages/chat-control/src/index.ts";
import * as transcriptMod from "../../packages/chat-transcript/src/index.ts";
import * as contextMod from "../../packages/context/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as llm from "../../packages/llm/src/index.ts";
import * as mock from "../../packages/mock-llm/src/index.ts";
import * as models from "../../packages/model-provider/src/index.ts";
import * as modelTypes from "../../packages/model-selection/src/types.ts";
import * as digestMod from "../../packages/session-digest/src/index.ts";
import * as sessions from "../../packages/session-manager/src/index.ts";

it("runs the first message of a draft session through the agent loop", { timeout: 20_000 }, async () => {
  vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  vi.stubEnv("HARNESS_MOCK_LLM", "0");
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
  vi.stubEnv("DEEPSEEK_API_KEY", undefined);
  try {
    const scope = web.createServerScope();
    try {
      await scope.ready();
      scope.get(models.ModelProviderManager).createProviderScope("mock").provide(
        models.ModelProvider,
        di.createDescriptor(mock.ScriptedMockLlmProvider, async () => "Hello back"),
      );
      const manager = scope.get(sessions.SessionManager);
      const id = "draft-first-message" as never;
      await manager.create({ id, workspaceId: "fixture", draft: true });
      const sessionScope = manager.sessions.get(id)!.scope;
      await sessionScope.ready();
      sessionScope.get(digestMod.SessionDigestService).set(modelTypes.sessionModelIdField, "mock" as never);

      expect(sessionScope.getOptional(chat.ChatControlService)).toBeUndefined();
      manager.undraft(id);
      expect(manager.sessions.get(id)?.draft).toBeUndefined();
      await sessionScope.ready();

      const control = sessionScope.get(chat.ChatControlService);
      const idle = control.waitForIdle();
      sessionScope.get(contextMod.Context).pending.push(
        llm.UserMessage.create({
          content: [llm.TextBlock.create({ text: "Hi" })],
        }),
      );
      await idle;

      const page = await sessionScope.get(transcriptMod.ChatTranscriptService).loadMessages();
      const texts = page.entries.map(({ message }) =>
        llm.extractText(llm.Message.deserialize(message).content),
      );
      expect(texts).toContain("Hello back");
      expect(page.entries.length).toBeGreaterThan(0);
    } finally {
      scope.dispose();
    }
  } finally {
    vi.unstubAllEnvs();
  }
});
