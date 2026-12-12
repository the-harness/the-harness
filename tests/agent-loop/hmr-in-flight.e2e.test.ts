import { expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("hands an in-flight step over to a hot-replaced AgentLoop without committing its draft", async () => {
  const modules = await createHarnessModules();
  try {
    const [agent, agentSetups, context, di, llm, linkedTree, mock, selection, sqlite, modelProvider] =
      await Promise.all([
        modules.load<typeof import("../../packages/agent-loop/src/index.ts")>(
          "/packages/agent-loop/src/index.ts",
        ),
        modules.load<typeof import("../../packages/agent-loop/src/setups.ts")>(
          "/packages/agent-loop/src/setups.ts",
        ),
        modules.load<typeof import("../../packages/context/src/index.ts")>(
          "/packages/context/src/index.ts",
        ),
        modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
        modules.load<typeof import("../../packages/llm/src/index.ts")>(
          "/packages/llm/src/index.ts",
        ),
        modules.load<typeof import("../../packages/linked-tree/src/index.ts")>(
          "/packages/linked-tree/src/index.ts",
        ),
        modules.load<typeof import("../../packages/mock-llm/src/index.ts")>(
          "/packages/mock-llm/src/index.ts",
        ),
        modules.load<typeof import("../../packages/model-selection/src/index.ts")>(
          "/packages/model-selection/src/index.ts",
        ),
        modules.load<typeof import("../../packages/sqlite/src/index.ts")>(
          "/packages/sqlite/src/index.ts",
        ),
        modules.load<typeof import("../../packages/model-provider/src/index.ts")>(
          "/packages/model-provider/src/index.ts",
        ),
      ]);
    const gate = new mock.MockGate();
    const root = di.Scope.createRoot();
    try {
      root.provideAll([
        di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
        linkedTree.LinkedTree,
        modelProvider.ModelProviderManager,
      ]);
      const providerScope = root.get(modelProvider.ModelProviderManager).createProviderScope("mock");
      providerScope.provide(
        modelProvider.ModelProvider,
        di.createDescriptor(mock.ScriptedMockLlmProvider, {
          providerId: "mock",
          models: [{ id: "mock-model", name: "Mock" }],
          handler: async (ctx) => {
            if (ctx.callIndex > 0) return "fresh reply";
            ctx.text("partial");
            await ctx.flush();
            await gate.wait(ctx.signal);
            return "";
          },
        }),
      );
      const provider = providerScope.get(modelProvider.ModelProvider) as InstanceType<
        typeof mock.ScriptedMockLlmProvider
      >;

      const session = root.createChild({ id: "session" });
      session.provideAll([context.Context, selection.ModelSelectionService, agent.AgentLoop]);
      await session.ready();
      session.get(selection.ModelSelectionService).select("mock-model");
      const transcript = session.get(context.Context);
      const input = llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "Go" })] });
      const queued = llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "More" })] });
      session.setup(() => agentSetups.useAgentLoop());
      transcript.pending.messages.push(input);

      await gate.arrived;
      expect(transcript.pending.index).toBe(1);
      await expect
        .poll(() => transcript.pending.messages.some((message) => message instanceof llm.AssistantMessage))
        .toBe(true);
      transcript.pending.messages.push(queued);

      class Replacement extends agent.AgentLoop {}
      expect(di.replaceService(agent.AgentLoop, Replacement)).toBe(1);
      await expect.poll(() => provider.requests.length).toBe(2);
      await expect.poll(() => session.get(agent.AgentLoop).isRunning.value).toBe(false);

      expect(provider.requests).toHaveLength(2);
      expect(
        provider.requests[1]!.request.messages.map((message) =>
          llm.extractText((message as InstanceType<typeof llm.ContentMessage>).content),
        ),
      ).toEqual(["Go", "More"]);
      const batches = await Array.fromAsync(transcript.readBackward());
      expect(batches.map((batch) => batch.messages.map((message) => message.id))).toEqual([
        [input.id, queued.id],
      ]);
      expect(
        transcript.pending.messages.map((message) =>
          message instanceof llm.AssistantMessage ? llm.extractText(message.content) : message,
        ),
      ).toEqual(["fresh reply"]);
    } finally {
      gate.release();
      root.dispose();
    }
  } finally {
    await modules.close();
  }
});
