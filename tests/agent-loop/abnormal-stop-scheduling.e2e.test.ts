import { brand } from "@harness/brand";
import type { ModelId, ModelProviderId } from "@harness/model";
import { expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("blocks sending after a failed step until its stop record is removed", async () => {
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
    const root = di.Scope.createRoot();
    try {
      root.provideAll([
        di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
        linkedTree.LinkedTree,
        modelProvider.ModelProviderManager,
      ]);
      const providerScope = root
        .get(modelProvider.ModelProviderManager)
        .createProviderScope(brand<ModelProviderId>("mock"));
      providerScope.provide(
        modelProvider.ModelProvider,
        di.createDescriptor(mock.ScriptedMockLlmProvider, {
          providerId: brand<ModelProviderId>("mock"),
          models: [{ id: "mock-model", name: "Mock" }],
          handler: (ctx) => {
            if (ctx.callIndex < 2) ctx.fail("Provider unavailable");
            return "Recovered";
          },
        }),
      );
      const provider = providerScope.get(modelProvider.ModelProvider) as InstanceType<
        typeof mock.ScriptedMockLlmProvider
      >;

      const session = root.createChild({ id: "session" });
      session.provideAll([context.Context, selection.ModelSelectionService, agent.AgentLoop]);
      await session.ready();
      session.get(selection.ModelSelectionService).select(brand<ModelId>("mock-model"));
      const transcript = session.get(context.Context);
      const loop = session.get(agent.AgentLoop);
      session.setup(() => agentSetups.useAgentLoop());
      const text = (value: string) =>
        llm.UserMessage.create({
          content: [llm.TextBlock.create({ text: value })],
        });

      const userIds = (index: number) =>
        provider.requests[index]!.request.messages
          .filter((message) => message instanceof llm.UserMessage)
          .map((message) => message.id);
      const failed = async () => {
        await expect.poll(() => transcript.state.get(agent.StopField) !== undefined).toBe(true);
        await expect.poll(() => loop.isRunning.value).toBe(false);
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(loop.shouldSend()).toBe(false);
      };
      const continueRun = () => transcript.state.delete(agent.StopField);

      const first = text("First");
      transcript.pending.push(first);
      await failed();
      expect(provider.requests).toHaveLength(1);
      expect(transcript.pending[0]).toBe(first);

      continueRun();
      await expect.poll(() => provider.requests.length).toBe(2);
      await failed();
      expect(userIds(1)).toEqual([first.id]);
      expect(provider.requests).toHaveLength(2);

      const second = text("Second");
      transcript.pending.push(second);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(provider.requests).toHaveLength(2);
      continueRun();
      await expect.poll(() => provider.requests.length).toBe(3);
      await expect.poll(() => loop.isRunning.value).toBe(false);
      expect(userIds(2)).toEqual([first.id, second.id]);
      expect(provider.requests).toHaveLength(3);
    } finally {
      root.dispose();
    }
  } finally {
    await modules.close();
  }
});
