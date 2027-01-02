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

it("releasing a session during a run with queued messages does not start the next run", async () => {
  stubServerEnv();
  const rejections: unknown[] = [];
  const onRejection = (reason: unknown) => rejections.push(reason);
  process.on("unhandledRejection", onRejection);
  try {
    const scope = web.createServerScope();
    const gate = new mock.MockGate();
    try {
      const provider = scope.get(models.ModelProviderManager).createProviderScope("mock");
      provider.provide(models.ModelProvider, di.createDescriptor(mock.ScriptedMockLlmProvider));
      const scripted = provider.get(models.ModelProvider) as InstanceType<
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
      const context = sessionScope.get(Context);
      const chatControl = sessionScope.get(chat.ChatControlService);
      const message = (text: string) =>
        llm.UserMessage.create({
          content: [llm.TextBlock.create({ text })],
        });
      const ended = chatControl.waitForIdle();
      void ended.then(() => context.pending.push(message("Queued follow-up")));
      context.pending.push(message("Start"));
      await gate.arrived;

      manager.remove(sessionId);
      gate.release();
      await ended;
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
