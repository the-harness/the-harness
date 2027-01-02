import { expect, it } from "vite-plus/test";
import { brand } from "@harness/brand";
import * as web from "../../apps/web/src/server/scope.ts";
import * as chat from "../../packages/chat-control/src/index.ts";
import { Context } from "../../packages/context/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as llm from "../../packages/llm/src/index.ts";
import * as mock from "../../packages/mock-llm/src/index.ts";
import * as models from "../../packages/model-provider/src/index.ts";
import * as sessions from "../../packages/session-manager/src/index.ts";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import { stubServerEnv } from "../helpers/test-lifecycle.ts";

it("completes a turn with the Codex preset in the web server", async () => {
  stubServerEnv();
  const root = web.createServerScope();
  try {
    root.get(models.ModelProviderManager).createProviderScope("mock").provide(
      models.ModelProvider,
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
});
