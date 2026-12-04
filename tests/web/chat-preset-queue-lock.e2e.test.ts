import { expect, it, vi } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";
import { serverCalls } from "../helpers/server-calls.ts";

it.each(["stop", "failure"] as const)("keeps the selected preset when an unanswered input returns after %s", async (ending) => {
  const modules = await createHarnessModules();
  vi.stubEnv("HARNESS_CHAT_DB", ":memory:");
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  vi.stubEnv("HARNESS_MOCK_LLM", "0");
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
  vi.stubEnv("DEEPSEEK_API_KEY", undefined);
  try {
    const [web, chat, di, llm, models, mock, transport, presets, catalog, sessions] = await Promise.all([
      modules.load<typeof import("../../apps/web/src/server/scope.ts")>("/apps/web/src/server/scope.ts"),
      modules.load<typeof import("../../packages/chat-session/src/index.ts")>("/packages/chat-session/src/index.ts"),
      modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
      modules.load<typeof import("../../packages/model-provider/src/index.ts")>("/packages/model-provider/src/index.ts"),
      modules.load<typeof import("../../packages/mock-llm/src/index.ts")>("/packages/mock-llm/src/index.ts"),
      modules.load<typeof import("../../packages/transport/src/index.ts")>("/packages/transport/src/index.ts"),
      modules.load<typeof import("../../packages/agent-preset/src/index.ts")>("/packages/agent-preset/src/index.ts"),
      modules.load<typeof import("../../packages/session-catalog/src/index.ts")>("/packages/session-catalog/src/index.ts"),
      modules.load<typeof import("../../packages/session-manager/src/index.ts")>("/packages/session-manager/src/index.ts"),
    ]);
    const root = web.createServerScope();
    const gate = new mock.MockGate();
    const used: string[] = [];
    root.setup(() => {
      for (const id of ["first", "second"]) {
        di.inject(presets.AgentPresetRegistry).usePreset({ prepare() {}, id, name: id, setup: () => { used.push(id); } });
      }
    });
    const sessionId = `preset-queue-${ending}`;
    const sessionCatalog = root.get(catalog.SessionCatalog);
    sessionCatalog.create({ id: sessionId, workspaceId: "fixture" });
    sessionCatalog.rename(sessionId, "Preset lock check");
    const session = root.get(sessions.SessionManager).get(sessionId)!.get(chat.ChatSession);
    let running: Promise<void> | undefined;
    try {
      root.get(models.ModelProviderManager).create({ id: "mock" }).provide(
        llm.LlmProvider,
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
      const start = async (presetId: string) => {
        await call("chat.start", { modelId: "mock", presetId });
        running = (async () => {
          for await (const _event of rpc.handleStream("/stream/chat.attachStream", [sessionId], undefined));
        })();
      };
      const input = llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "Check the preset" })] });
      session.pending.items.push(input);
      await start("second");
      await gate.arrived;
      expect(sessionCatalog.get(sessionId)?.presetId).toBe("second");
      if (ending === "stop") await call("chat.abortRun");
      else gate.release();
      await running;
      expect(session.status.value.runId).toBeNull();
      expect(session.status.value.notice).toBe(ending === "stop"
        ? ""
        : "Request failed: Preset verification failure — message returned to queue.");
      expect(session.pending.items.map(({ id }) => id)).toEqual([input.id]);

      await call("chat.configure", { presetId: "first" });
      expect(sessionCatalog.get(sessionId)?.presetId).toBe("second");
      await start("first");
      await running;
      expect(session.pending.items).toHaveLength(0);
      expect(sessionCatalog.get(sessionId)?.presetId).toBe("second");
      expect(used).toEqual(["second"]);
      expect(session.status.value.notice).toBe("");
    } finally {
      session.abort();
      gate.release();
      await running;
      root.dispose();
    }
  } finally {
    vi.unstubAllEnvs();
    await modules.close();
  }
});
