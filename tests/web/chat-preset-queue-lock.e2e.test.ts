import { expect, it } from "vite-plus/test";
import { brand } from "@harness/brand";
import * as web from "../../apps/web/src/server/scope.ts";
import * as presets from "../../packages/agent-preset/src/index.ts";
import type { AgentPresetId } from "../../packages/agent-preset/src/types.ts";
import * as chatControlMod from "../../packages/chat-control/src/index.ts";
import { Context } from "../../packages/context/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as llm from "../../packages/llm/src/index.ts";
import * as mock from "../../packages/mock-llm/src/index.ts";
import * as models from "../../packages/model-provider/src/index.ts";
import * as sessions from "../../packages/session-manager/src/index.ts";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import * as transport from "../../packages/transport/src/index.ts";
import { ownerMeta } from "../helpers/access.ts";
import { serverCalls } from "../helpers/server-calls.ts";
import { stubServerEnv } from "../helpers/test-lifecycle.ts";

it.each(["stop", "failure"] as const)("keeps the selected preset when an unanswered input returns after %s", async (ending) => {
  stubServerEnv({ HARNESS_MOCK_LLM: "0" });
  const root = web.createServerScope();
  const gate = new mock.MockGate();
  const used: string[] = [];
  root.setup(() => {
    for (const id of ["first", "second"]) {
      di.inject(presets.AgentPresetRegistry).usePreset({ prepare() {}, id: brand<AgentPresetId>(id), name: id, setup: () => { used.push(id); } });
    }
  });
  const sessionId = brand<SessionId>(`preset-queue-${ending}`);
  await root.get(sessions.SessionManager).create({ id: sessionId, workspaceId: "fixture", title: "Preset lock check", draft: true });
  const sessionScope = root.get(sessions.SessionManager).sessions.get(sessionId)?.scope!;
  const chatControl = sessionScope.get(chatControlMod.ChatControlService);
  let running: Promise<void> | undefined;
  try {
    root.get(models.ModelProviderManager).createProviderScope("mock").provide(
      models.ModelProvider,
      di.createDescriptor(mock.ScriptedMockLlmProvider, async (ctx) => {
        if (ctx.callIndex === 0) {
          ctx.think("Checking");
          await ctx.flush();
          await gate.wait(ctx.signal);
          if (ending === "failure") throw new Error("Preset verification failure");
        }
        return "Done";
      }),
    );
    const rpc = serverCalls(root.get(transport.ServerTransport), ownerMeta());
    const call = (name: string, body?: unknown) => rpc.handleCall(name, [sessionId], body);
    const start = async (presetId: string, message?: typeof input) => {
      await call("agentPreset.select", { presetId });
      await call("modelSelection.configure", { modelId: "mock" });
      // Register before starting so the turn's end is observed even if it finishes quickly.
      running = chatControl.waitForIdle();
      await rpc.handleCall("chat.start", [], { sessionId, message });
    };
    const input = llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "Check the preset" })] });
    await start("second", input);
    await gate.arrived;
    expect(sessionCatalog.get(sessionId)?.presetId).toBe("second");
    if (ending === "stop") await call("chatControl.abort");
    else gate.release();
    await running;
    expect(chatControl.isRunning.value).toBe(false);
    expect(chatControl.notice.value).toBe(ending === "stop"
      ? ""
      : "Request failed: Preset verification failure — message returned to queue.");
    expect(
      sessionScope.get(Context).pending
        .filter((m) => m instanceof llm.UserMessage)
        .map(({ id }) => id),
    ).toEqual([input.id]);

    await call("agentPreset.select", { presetId: "first" });
    expect(sessionCatalog.get(sessionId)?.presetId).toBe("second");
    const rerun = chatControl.waitForIdle();
    const pending = sessionScope.get(Context).pending;
    const [returned] = pending.splice(pending.findIndex(({ id }) => id === input.id), 1);
    pending.push(returned!);
    await rerun;
    expect(sessionScope.get(Context).pending.filter((m) => m instanceof llm.UserMessage)).toHaveLength(0);
    expect(sessionCatalog.get(sessionId)?.presetId).toBe("second");
    expect(used).toEqual(["second"]);
    expect(chatControl.notice.value).toBe("");
  } finally {
    chatControl.abort();
    gate.release();
    await running;
    root.dispose();
  }
});
