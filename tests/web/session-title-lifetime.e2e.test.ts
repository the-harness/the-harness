import { expect, it } from "vite-plus/test";
import * as web from "../../apps/web/src/server/scope.ts";
import * as chat from "../../packages/chat-control/src/index.ts";
import { Context } from "../../packages/context/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as llmSystemPrompt from "../../packages/llm-system-prompt/src/index.ts";
import * as llm from "../../packages/llm/src/index.ts";
import * as mock from "../../packages/mock-llm/src/index.ts";
import * as models from "../../packages/model-provider/src/index.ts";
import * as digests from "../../packages/session-digest/src/index.ts";
import * as sessions from "../../packages/session-manager/src/index.ts";
import { sessionTitleField } from "../../packages/session-title/src/index.ts";
import * as transport from "../../packages/transport/src/index.ts";
import { ownerMeta } from "../helpers/access.ts";
import { serverCalls } from "../helpers/server-calls.ts";
import { stubServerEnv } from "../helpers/test-lifecycle.ts";

it("releases title generation with the session after its chat turn has finished", async () => {
  stubServerEnv();
  const root = web.createServerScope();
  const gate = new mock.MockGate();
  try {
    let titleSignal: AbortSignal | undefined;
    root.get(models.ModelProviderManager).createProviderScope("mock").provide(
      models.ModelProvider,
      di.createDescriptor(mock.ScriptedMockLlmProvider, async (ctx) => {
        const systemPrompt = llmSystemPrompt.projectSystemPrompt(ctx.request.messages, false).systemPrompt;
        if (!systemPrompt?.startsWith("Generate a concise, single-line title")) return "Done";
        titleSignal = ctx.signal;
        await gate.wait(ctx.signal);
        return "Generated title";
      }),
    );

    const id = "reused-id";
    const requests = serverCalls(root.get(transport.ServerTransport), ownerMeta());
    const create = () => requests.handleCall("sessions.create", [], { id, workspaceId: "default" });
    const remove = () => requests.handleCall("sessions.remove", [], { id });
    const rename = (target: string, title: string) =>
      requests.handleCall("session-title.rename", [], { id: target, title });
    const send = async (text: string) => {
      const sessionScope = root.get(sessions.SessionManager).sessions.get(id)?.scope!;
      const ended = sessionScope.get(chat.ChatControlService).waitForIdle();
      sessionScope.get(Context).pending.push(
        llm.UserMessage.create({
          content: [llm.TextBlock.create({ text })],
        }),
      );
      await ended;
    };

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
});
