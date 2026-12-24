import { expect, it, vi } from "vite-plus/test";
import { brand } from "@harness/brand";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";
import { serverCalls } from "../helpers/server-calls.ts";
import { createOwnerMeta } from "../helpers/access.ts";

it("keeps the running model when another client picks a different one", async () => {
  const modules = await createHarnessModules();
  const ownerMeta = await createOwnerMeta(modules.load);
  vi.stubEnv("HARNESS_DATA_DIR", ":memory:");
  vi.stubEnv("HARNESS_SECRET_STORAGE_KEY_FILE", undefined);
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", undefined);
  vi.stubEnv("DEEPSEEK_API_KEY", undefined);
  try {
    const [web, chat, di, llm, models, mock, transport] = await Promise.all([
      modules.load<typeof import("../../apps/web/src/server/scope.ts")>(
        "/apps/web/src/server/scope.ts",
      ),
      modules.load<typeof import("../../packages/chat-control/src/index.ts")>(
        "/packages/chat-control/src/index.ts",
      ),
      modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
      modules.load<typeof import("../../packages/model-provider/src/index.ts")>(
        "/packages/model-provider/src/index.ts",
      ),
      modules.load<typeof import("../../packages/mock-llm/src/index.ts")>(
        "/packages/mock-llm/src/index.ts",
      ),
      modules.load<typeof import("../../packages/transport/src/index.ts")>(
        "/packages/transport/src/index.ts",
      ),
    ]);
    const { SessionManager } = await modules.load<
      typeof import("../../packages/session-manager/src/index.ts")
    >("/packages/session-manager/src/index.ts");
    const { ReasoningField } = await modules.load<
      typeof import("../../packages/model-selection/src/index.ts")
    >("/packages/model-selection/src/index.ts");
    const scope = web.createServerScope();
    const gate = new mock.MockGate();
    const queuedGate = new mock.MockGate();
    const requests: string[] = [];
    try {
      await scope.ready();
      scope
        .get(models.ModelProviderManager)
        .createProviderScope()
        .provide(
          models.ModelProvider,
          di.createDescriptor(mock.ScriptedMockLlmProvider, {
            models: [{ id: "first-model" }, { id: "second-model", reasoning: ["high"] }],
            handler: async (ctx) => {
              requests.push(
                [ctx.request.model, ctx.request.options?.get(ReasoningField)]
                  .filter(Boolean)
                  .join(" "),
              );
              ctx.text("OK");
              await ctx.flush();
              if (ctx.callIndex === 0) await gate.wait(ctx.signal);
              if (ctx.lastUserText === "Queued input") await queuedGate.wait(ctx.signal);
            },
          }),
        );
      const rpcServer = serverCalls(scope.get(transport.ServerTransport), ownerMeta);
      const sessionId = brand<SessionId>("model-ownership");
      const sessions = scope.get(SessionManager);
      await sessions.create({ id: sessionId, draft: true });
      await rpcServer.handleCall("session-title.rename", [], {
        id: sessionId,
        title: "Model ownership",
      });
      await rpcServer.handleCall("modelSelection.configure", [sessionId], {
        modelId: "first-model",
      });
      await rpcServer.handleCall("sessions.undraft", [], { id: sessionId });
      const session = sessions.sessions.get(sessionId)!.scope;
      await session.ready();
      const control = session.get(chat.ChatControlService);
      const send = async (target: "pending" | "queue", text: string) => {
        const message = llm.UserMessage.create({ content: [llm.TextBlock.create({ text })] });
        await rpcServer.handleCall("chatQueue.push", [sessionId], {
          target,
          messages: [llm.Message.serialize(message)],
        });
      };

      try {
        await send("pending", "Start the run");
        await gate.arrived;
        expect(requests).toEqual(["first-model"]);
        await rpcServer.handleCall("modelSelection.configure", [sessionId], {
          modelId: "second-model",
          options: { reasoning: "high" },
        });
        await send("pending", "Continue the run");
        await send("queue", "Queued input");
        gate.release();
        await queuedGate.arrived;
        expect(requests).toEqual(["first-model", "first-model", "second-model high"]);
        queuedGate.release();
        await expect.poll(() => control.isRunning.value).toBe(false);

        await send("pending", "Start a different run");
        await expect.poll(() => requests[3]).toBe("second-model high");
      } finally {
        control.abort();
        gate.release();
        queuedGate.release();
        await expect.poll(() => control.isRunning.value).toBe(false);
      }
    } finally {
      scope.dispose();
    }
  } finally {
    vi.unstubAllEnvs();
    await modules.close();
  }
});
