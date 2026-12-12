import { expect, it, vi } from "vite-plus/test";
import { brand } from "@harness/brand";
import type { AgentPresetId } from "../../packages/agent-preset/src/types.ts";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";
import { serverCalls } from "../helpers/server-calls.ts";

it.each(["stop", "failure"] as const)("keeps the selected preset when an unanswered input returns after %s", async (ending) => {
  const modules = await createHarnessModules();
  vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  vi.stubEnv("HARNESS_MOCK_LLM", "0");
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
  vi.stubEnv("DEEPSEEK_API_KEY", undefined);
  try {
    const [web, chat, chatControlMod, chatTranscriptMod, di, llm, models, mock, transport, presets, sessions] = await Promise.all([
      modules.load<typeof import("../../apps/web/src/server/scope.ts")>("/apps/web/src/server/scope.ts"),
      modules.load<typeof import("../../packages/chat-control/src/index.ts")>("/packages/chat-control/src/index.ts"),
      modules.load<typeof import("../../packages/chat-control/src/index.ts")>("/packages/chat-control/src/index.ts"),
      modules.load<typeof import("../../packages/chat-transcript/src/index.ts")>("/packages/chat-transcript/src/index.ts"),
      modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
      modules.load<typeof import("../../packages/model-provider/src/index.ts")>("/packages/model-provider/src/index.ts"),
      modules.load<typeof import("../../packages/mock-llm/src/index.ts")>("/packages/mock-llm/src/index.ts"),
      modules.load<typeof import("../../packages/transport/src/index.ts")>("/packages/transport/src/index.ts"),
      modules.load<typeof import("../../packages/agent-preset/src/index.ts")>("/packages/agent-preset/src/index.ts"),
      modules.load<typeof import("../../packages/session-manager/src/index.ts")>("/packages/session-manager/src/index.ts"),
    ]);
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
    const transcript = sessionScope.get(chatTranscriptMod.ChatTranscriptService);
    const { Context } = await modules.load<typeof import("../../packages/context/src/index.ts")>("/packages/context/src/index.ts");
    let running: Promise<void> | undefined;
    try {
      root.get(models.ModelProviderManager).createProviderScope("mock").provide(
        (await modules.load<typeof import("../../packages/model-provider/src/index.ts")>("/packages/model-provider/src/index.ts")).ModelProvider,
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
      const rpc = serverCalls(root.get(transport.ServerTransport));
      const call = (name: string, body?: unknown) => rpc.handleCall(name, [sessionId], body);
      const start = async (presetId: string, message?: typeof input) => {
        await call("agentPreset.select", { presetId });
        await call("modelSelection.configure", { modelId: "mock" });
        await rpc.handleCall("chat.start", [], { sessionId, message });
        const streamAbort = new AbortController();
        chatControl.hooks.runEnd.use((_end, next) => {
          next();
          streamAbort.abort();
        });
        running = (async () => {
          for await (const _event of rpc.handleStream("/stream/chatTranscript.subscribe", [sessionId], undefined, streamAbort.signal));
        })();
      };
      const input = llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "Check the preset" })] });
      await start("second", input);
      await gate.arrived;
      expect(sessionCatalog.get(sessionId)?.presetId).toBe("second");
      if (ending === "stop") await call("chatControl.abortRun");
      else gate.release();
      await running;
      expect(chatControl.isRunning.value).toBe(false);
      expect(chatControl.notice.value).toBe(ending === "stop"
        ? ""
        : "Request failed: Preset verification failure — message returned to queue.");
      expect(
        sessionScope.get(Context).pending.messages
          .filter((m) => m instanceof llm.UserMessage)
          .map(({ id }) => id),
      ).toEqual([input.id]);

      await call("agentPreset.select", { presetId: "first" });
      expect(sessionCatalog.get(sessionId)?.presetId).toBe("second");
      const pending = sessionScope.get(Context).pending.messages;
      const [returned] = pending.splice(pending.findIndex(({ id }) => id === input.id), 1);
      pending.push(returned!);
      for await (const event of transcript.subscribe()) {
        if (event.type === "run_end") break;
      }
      expect(sessionScope.get(Context).pending.messages.filter((m) => m instanceof llm.UserMessage)).toHaveLength(0);
      expect(sessionCatalog.get(sessionId)?.presetId).toBe("second");
      expect(used).toEqual(["second"]);
      expect(chatControl.notice.value).toBe("");
    } finally {
      chatControl.abort();
      gate.release();
      await running;
      root.dispose();
    }
  } finally {
    vi.unstubAllEnvs();
    await modules.close();
  }
});
