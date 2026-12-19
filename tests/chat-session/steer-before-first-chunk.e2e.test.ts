import { brand } from "@harness/brand";
import type { ModelId, ModelProviderId } from "@harness/model";
import { expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("resends with the steer input when steering preempts a step", async () => {
  const modules = await createHarnessModules();
  try {
    const [agent, agentSetups, chat, chatSetups, context, di, llm, linkedTree, mock, selection, sqlite, modelProvider] =
      await Promise.all([
        modules.load<typeof import("../../packages/agent-loop/src/index.ts")>("/packages/agent-loop/src/index.ts"),
        modules.load<typeof import("../../packages/agent-loop/src/setups.ts")>("/packages/agent-loop/src/setups.ts"),
        modules.load<typeof import("../../packages/chat-control/src/index.ts")>("/packages/chat-control/src/index.ts"),
        modules.load<typeof import("../../packages/chat-control/src/setups.ts")>("/packages/chat-control/src/setups.ts"),
        modules.load<typeof import("../../packages/context/src/index.ts")>("/packages/context/src/index.ts"),
        modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
        modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
        modules.load<typeof import("../../packages/linked-tree/src/index.ts")>("/packages/linked-tree/src/index.ts"),
        modules.load<typeof import("../../packages/mock-llm/src/index.ts")>("/packages/mock-llm/src/index.ts"),
        modules.load<typeof import("../../packages/model-selection/src/index.ts")>("/packages/model-selection/src/index.ts"),
        modules.load<typeof import("../../packages/sqlite/src/index.ts")>("/packages/sqlite/src/index.ts"),
        modules.load<typeof import("../../packages/model-provider/src/index.ts")>("/packages/model-provider/src/index.ts"),
      ]);
    const root = di.Scope.createRoot();
    try {
      root.provideAll([
        di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
        linkedTree.LinkedTree,
        modelProvider.ModelProviderManager,
      ]);
      const gate = new mock.MockGate();
      const providerScope = root
        .get(modelProvider.ModelProviderManager)
        .createProviderScope(brand<ModelProviderId>("mock"));
      providerScope.provide(
        modelProvider.ModelProvider,
        di.createDescriptor(mock.ScriptedMockLlmProvider, {
          providerId: brand<ModelProviderId>("mock"),
          models: [{ id: "mock-model", name: "Mock" }],
          handler: async (ctx) => {
            if (ctx.callIndex === 0) await gate.wait(ctx.signal);
            return "Done";
          },
        }),
      );
      const provider = providerScope.get(modelProvider.ModelProvider) as InstanceType<
        typeof mock.ScriptedMockLlmProvider
      >;

      const session = root.createChild({ id: "session" });
      session.provideAll([
        context.Context,
        selection.ModelSelectionService,
        agent.AgentLoop,
        chat.ChatControlService,
      ]);
      await session.ready();
      session.get(selection.ModelSelectionService).select(brand<ModelId>("mock-model"));
      const transcript = session.get(context.Context);
      const loop = session.get(agent.AgentLoop);
      const control = session.get(chat.ChatControlService);
      session.setup(() => {
        agentSetups.useAgentLoop();
        chatSetups.useChatControlRunWatch();
        chatSetups.useChatControlStreamChunkHook();
        chatSetups.useChatControlErrorHook();
      });
      const text = (value: string) =>
        llm.UserMessage.create({
          content: [llm.TextBlock.create({ text: value })],
        });

      const first = text("First");
      transcript.pending.push(first);
      await gate.arrived;
      const steered = text("Steer");
      transcript.pending.push(steered);
      control.steer();

      await expect.poll(() => provider.requests.length).toBe(2);
      await expect.poll(() => loop.isRunning.value).toBe(false);
      expect(
        provider.requests[1]!.request.messages
          .filter((message) => message instanceof llm.UserMessage)
          .map((message) => message.id),
      ).toEqual([first.id, steered.id]);
      expect(transcript.state.get(agent.StopField)).toBeUndefined();
    } finally {
      root.dispose();
    }
  } finally {
    await modules.close();
  }
});
