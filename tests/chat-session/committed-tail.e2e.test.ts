import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";
import { createHarnessModules } from "../helpers/harness-modules.ts";

function createTempDir(prefix: string): string {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  return mkdtempSync(join(artifacts, prefix));
}

describe("committed tail", () => {
  it("streams each step into the committed tail, keeps a stopped reply, and resumes from it", async () => {
    const dir = createTempDir("committed-tail-");
    const modules = await createHarnessModules();
    try {
      const [
        agentLoopMod,
        agentLoopSetups,
        brandMod,
        chatControlMod,
        chatControlSetups,
        chatTranscriptMod,
        chatTranscriptSetups,
        contextMod,
        di,
        linkedTreeMod,
        llmMod,
        mockLlmMod,
        modelProviderMod,
        modelSelectionMod,
        sqliteMod,
        toolCallMod,
        toolCallSetups,
      ] = await Promise.all([
        modules.load<typeof import("../../packages/agent-loop/src/index.ts")>(
          "/packages/agent-loop/src/index.ts",
        ),
        modules.load<typeof import("../../packages/agent-loop/src/setups.ts")>(
          "/packages/agent-loop/src/setups.ts",
        ),
        modules.load<typeof import("../../packages/brand/src/index.ts")>(
          "/packages/brand/src/index.ts",
        ),
        modules.load<typeof import("../../packages/chat-control/src/index.ts")>(
          "/packages/chat-control/src/index.ts",
        ),
        modules.load<typeof import("../../packages/chat-control/src/setups.ts")>(
          "/packages/chat-control/src/setups.ts",
        ),
        modules.load<typeof import("../../packages/chat-transcript/src/index.ts")>(
          "/packages/chat-transcript/src/index.ts",
        ),
        modules.load<typeof import("../../packages/chat-transcript/src/setups.ts")>(
          "/packages/chat-transcript/src/setups.ts",
        ),
        modules.load<typeof import("../../packages/context/src/index.ts")>(
          "/packages/context/src/index.ts",
        ),
        modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
        modules.load<typeof import("../../packages/linked-tree/src/index.ts")>(
          "/packages/linked-tree/src/index.ts",
        ),
        modules.load<typeof import("../../packages/llm/src/index.ts")>(
          "/packages/llm/src/index.ts",
        ),
        modules.load<typeof import("../../packages/mock-llm/src/index.ts")>(
          "/packages/mock-llm/src/index.ts",
        ),
        modules.load<typeof import("../../packages/model-provider/src/index.ts")>(
          "/packages/model-provider/src/index.ts",
        ),
        modules.load<typeof import("../../packages/model-selection/src/index.ts")>(
          "/packages/model-selection/src/index.ts",
        ),
        modules.load<typeof import("../../packages/sqlite/src/index.ts")>(
          "/packages/sqlite/src/index.ts",
        ),
        modules.load<typeof import("../../packages/tool-call/src/index.ts")>(
          "/packages/tool-call/src/index.ts",
        ),
        modules.load<typeof import("../../packages/tool-call/src/setups.ts")>(
          "/packages/tool-call/src/setups.ts",
        ),
      ]);

      const turn2Streaming = Promise.withResolvers<void>();
      let step = 0;

      const root = di.Scope.createRoot();
      root.provideAll([
        di.createDescriptor(sqliteMod.SqliteService, { path: join(dir, "chat.db") }),
        linkedTreeMod.LinkedTree,
        modelProviderMod.ModelProviderManager,
      ]);
      await root.ready();

      try {
        const providerScope = root
          .get(modelProviderMod.ModelProviderManager)
          .createProviderScope(brandMod.brand("mock"));
        providerScope.provide(
          modelProviderMod.ModelProvider,
          di.createDescriptor(mockLlmMod.ScriptedMockLlmProvider, async (ctx) => {
            step += 1;
            if (step === 1) {
              ctx.toolCall("echo", { value: "ping" });
              return;
            }
            if (step === 2) {
              ctx.text("Turn 1 final reply");
              return;
            }
            if (step === 3) {
              ctx.text("Turn 2 streaming...");
              await ctx.flush();
              turn2Streaming.resolve();
              await ctx.waitForAbort();
              return;
            }
            ctx.text("Turn 3 reply");
          }),
        );
        await root.ready();
        const provider = providerScope.get(modelProviderMod.ModelProvider) as InstanceType<
          typeof mockLlmMod.ScriptedMockLlmProvider
        >;

        const sessionScope = root.createChild({ id: "session:committed-tail" });
        sessionScope.setup(() => {
          di.useServices([
            contextMod.Context,
            modelSelectionMod.ModelSelectionService,
            toolCallMod.ToolCallService,
            agentLoopMod.AgentLoop,
            chatControlMod.ChatControlService,
            chatTranscriptMod.ChatTranscriptService,
          ]);
          toolCallSetups.useToolCallExecuteHook();
          agentLoopSetups.useAgentLoop();
          chatControlSetups.useChatControlStreamChunkHook();
          chatControlSetups.useChatControlOutputHook();
          chatControlSetups.useChatControlErrorHook();
          chatControlSetups.useChatControlRunWatch();
          chatTranscriptSetups.useChatTranscriptToolCallHook();
          chatTranscriptSetups.useChatTranscriptStreamChunkHook();
          chatTranscriptSetups.useChatTranscriptOutputHook();

          di.inject(toolCallMod.ToolCallService).useTool(
            toolCallMod.functionTool({
              name: "echo",
              description: "Echo input",
              parameters: z.object({ value: z.string() }),
              execute: async ({ value }) => `echo:${value}`,
            }),
          );
        });
        await sessionScope.ready();

        const modelSelection = sessionScope.get(modelSelectionMod.ModelSelectionService);
        modelSelection.select(modelSelection.models[0]!.id);

        const context = sessionScope.get(contextMod.Context);
        const loop = sessionScope.get(agentLoopMod.AgentLoop);
        const control = sessionScope.get(chatControlMod.ChatControlService);
        const transcript = sessionScope.get(chatTranscriptMod.ChatTranscriptService);
        const text = (message: InstanceType<typeof llmMod.Message>) =>
          message instanceof llmMod.ToolResultMessage
            ? `tool:${message.toolName}`
            : llmMod.extractText((message as InstanceType<typeof llmMod.ContentMessage>).content);

        const send = (value: string) => {
          const ended = control.waitForIdle();
          context.pending.push(
            llmMod.UserMessage.create({
              content: [llmMod.TextBlock.create({ text: value })],
            }),
          );
          return ended;
        };
        const loadTexts = async () => {
          const page = await transcript.loadMessages({ limit: 30 });
          return page.entries.map((entry) => text(llmMod.Message.deserialize(entry.message)));
        };
        const committedTexts = async () =>
          (await Array.fromAsync(context.readBackward(), ({ message }) => text(message))).reverse();

        // Turn 1: a tool step and a final reply, every message committed as it is produced.
        await send("Turn 1");
        expect(await committedTexts()).toEqual(["Turn 1", "", "tool:echo", "Turn 1 final reply"]);
        expect(await loadTexts()).toEqual(await committedTexts());
        expect(context.pending).toEqual([]);

        // Turn 2: the partial reply is itself the committed head, so history and UI see it grow.
        const turn2 = send("Turn 2");
        await turn2Streaming.promise;
        const draftText = () => {
          const draft = context.pending.find((message) =>
            message instanceof llmMod.AssistantMessage && agentLoopMod.isInFlightDraft(message),
          );
          return draft ? text(draft) : "";
        };
        await expect.poll(draftText).toBe("Turn 2 streaming...");
        expect(await loadTexts()).toEqual([
          "Turn 1",
          "",
          "tool:echo",
          "Turn 1 final reply",
          "Turn 2",
          "Turn 2 streaming...",
        ]);
        expect(text(context.head!)).toBe("Turn 2");

        // Stop mid-stream: the partial reply stays committed and marked, nothing returns to pending.
        control.abort();
        await turn2;
        expect(await committedTexts()).toEqual([
          "Turn 1",
          "",
          "tool:echo",
          "Turn 1 final reply",
          "Turn 2",
          "Turn 2 streaming...",
        ]);
        expect(await loadTexts()).toEqual(await committedTexts());
        expect(context.head!.meta.get(llmMod.IncompleteField)).toBeInstanceOf(
          llmMod.AbortedErrorInfo,
        );
        expect(context.pending).toEqual([]);
        expect(context.state.get(agentLoopMod.StopField)).toBeInstanceOf(llmMod.AbortedErrorInfo);
        expect(loop.shouldSend()).toBe(false);

        // Turn 3: resuming replays the kept partial reply to the model once.
        control.resume();
        await send("Turn 3");
        expect(await loadTexts()).toEqual([
          ...(await committedTexts()).slice(0, 6),
          "Turn 3",
          "Turn 3 reply",
        ]);
        const conversation = provider.requests
          .at(-1)!
          .request.messages.filter(
            (message) =>
              message instanceof llmMod.UserMessage || message instanceof llmMod.AssistantMessage,
          );
        expect(conversation.map(text)).toEqual([
          "Turn 1",
          "",
          "Turn 1 final reply",
          "Turn 2",
          "Turn 2 streaming...",
          "Turn 3",
        ]);
      } finally {
        root.dispose();
      }
    } finally {
      await modules.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
