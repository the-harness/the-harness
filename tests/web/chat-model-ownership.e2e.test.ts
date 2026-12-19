import { expect, it, vi } from "vite-plus/test";
import { brand } from "@harness/brand";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";
import { serverCalls } from "../helpers/server-calls.ts";

it("keeps the running model when another client picks a different one", async () => {
  const modules = await createHarnessModules();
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
    try {
      scope
        .get(models.ModelProviderManager)
        .createProviderScope("mock")
        .provide(
          (await modules.load<typeof import("../../packages/model-provider/src/index.ts")>("/packages/model-provider/src/index.ts")).ModelProvider,
          di.createDescriptor(mock.ScriptedMockLlmProvider, {
            models: [{ id: "first-model" }, { id: "second-model", reasoning: ["high"] }],
            handler: async (ctx) => {
              ctx.text([ctx.request.model, ctx.request.options?.get(ReasoningField)].filter(Boolean).join(" "));
              await ctx.flush();
              if (ctx.callIndex === 0) await gate.wait(ctx.signal);
              if (ctx.lastUserText === "Queued input") await queuedGate.wait(ctx.signal);
            },
          }),
        );
      const rpcServer = serverCalls(scope.get(transport.ServerTransport));
      const streamServer = serverCalls(scope.get(transport.ServerTransport));
      const sessionId = brand<SessionId>("model-ownership");
      await scope.get(SessionManager).create({ id: sessionId, workspaceId: "default", title: "Model ownership", draft: true });
      const sessionRuntimeScope = scope.get(SessionManager).sessions.get(sessionId)?.scope!;
      const { ChatControlService } = await modules.load<typeof import("../../packages/chat-control/src/index.ts")>("/packages/chat-control/src/index.ts");
      const chatControl = sessionRuntimeScope.get(ChatControlService);
      const { Context } = await modules.load<typeof import("../../packages/context/src/index.ts")>("/packages/context/src/index.ts");
      const chatTranscriptTypes = await modules.load<typeof import("../../packages/chat-transcript/src/types.ts")>("/packages/chat-transcript/src/types.ts");
      const sessionScope = [sessionId];
      const enqueue = (text: string) =>
        sessionRuntimeScope.get(Context).pending.push(
            llm.UserMessage.create({ content: [llm.TextBlock.create({ text })] }),
          );
      const streamAbort = new AbortController();
      const start = async (modelId: string, text: string) => {
        await rpcServer.handleCall("modelSelection.configure", sessionScope, { modelId });
        await rpcServer.handleCall("chat.start", [], {
          sessionId,
          message: llm.UserMessage.create({ content: [llm.TextBlock.create({ text })] }),
        });
        return streamServer
          .handleStream("/stream/chatTranscript.subscribe", sessionScope, undefined, streamAbort.signal)
          [Symbol.asyncIterator]();
      };
      // Live updates replace the committed tail; each new assistant index is one step's reply.
      let lastAssistantIndex = -1;
      const nextOutput = async (events: AsyncIterator<unknown>) => {
        for (;;) {
          const next = await events.next();
          if (next.done) return undefined;
          const update = chatTranscriptTypes.ChatTranscriptEvent.deserialize(
            next.value as import("../../packages/variants/src/index.ts").SerializedVariant,
          );
          if (!(update instanceof chatTranscriptTypes.ChatTranscriptUpdate)) continue;
          const entry = update.messages.findLast(
            ({ message }) => message instanceof llm.AssistantMessage,
          );
          if (!entry || entry.index <= lastAssistantIndex) continue;
          const text = llm.extractText(
            (entry.message as InstanceType<typeof llm.AssistantMessage>).content,
          );
          if (!text) continue;
          lastAssistantIndex = entry.index;
          return text;
        }
      };

      let events = await start("first-model", "Start the run");
      try {
        expect(await nextOutput(events)).toBe("first-model");
        await gate.arrived;
        await rpcServer.handleCall("modelSelection.configure", sessionScope, {
          modelId: "second-model",
          options: { reasoning: "high" },
        });
        enqueue("Continue the run");
        await rpcServer.handleCall("chatQueue.push", sessionScope, {
          target: "queue",
          messages: [
            llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "Queued input" })] }),
          ],
        });
        gate.release();
        expect(await nextOutput(events)).toBe("first-model");

        await queuedGate.arrived;
        expect(await nextOutput(events)).toBe("second-model high");
        queuedGate.release();

        enqueue("Start a different run");
        expect(await nextOutput(events)).toBe("second-model high");
      } finally {
        streamAbort.abort();
        chatControl.abort();
        gate.release();
        queuedGate.release();
        while (!(await events.next()).done) {
          // Let the run settle before disposing the server scope.
        }
      }
    } finally {
      scope.dispose();
    }
  } finally {
    vi.unstubAllEnvs();
    await modules.close();
  }
});
