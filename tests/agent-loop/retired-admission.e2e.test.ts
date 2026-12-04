import { expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("rejects new work through a replaced AgentLoop and keeps the input for its successor", async () => {
  const modules = await createHarnessModules();
  try {
    const [agent, context, di, llm, linkedTree, mock, models, selection, sqlite] = await Promise.all([
      modules.load<typeof import("../../packages/agent-loop/src/index.ts")>(
        "/packages/agent-loop/src/index.ts",
      ),
      modules.load<typeof import("../../packages/context/src/index.ts")>(
        "/packages/context/src/index.ts",
      ),
      modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
      modules.load<typeof import("../../packages/linked-tree/src/index.ts")>(
        "/packages/linked-tree/src/index.ts",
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
    ]);
    const root = di.createRootScope();
    try {
      root.provideAll([
        di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
        linkedTree.LinkedTree,
        models.ModelProviderManager,
        llm.LlmService,
      ]);
      const providerScope = root.get(models.ModelProviderManager).create({ id: "mock" });
      providerScope.provide(
        llm.LlmProvider,
        di.createDescriptor(mock.ScriptedMockLlmProvider, {
          providerId: "mock",
          models: [{ id: "mock-model", name: "Mock" }],
        }),
      );
      const provider = providerScope.get(llm.LlmProvider) as InstanceType<
        typeof mock.ScriptedMockLlmProvider
      >;
      provider.enqueue("fresh reply");

      const session = root.createChild({ id: "session" });
      session.provideAll([
        di.createDescriptor(context.Context, { id: "session" }),
        di.createDescriptor(selection.ModelSelectionService, {
          provider: "mock",
          model: "mock-model",
        }),
        agent.AgentLoop,
      ]);
      const transcript = session.get(context.Context);
      const retired = session.get(agent.AgentLoop);
      const input = llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "Go" })] });
      transcript.pending.push(input);

      class Replacement extends agent.AgentLoop {}
      expect(di.replaceService(agent.AgentLoop, Replacement)).toBe(1);
      expect(session.isDisposed).toBe(false);
      const replacement = session.get(agent.AgentLoop);
      expect(replacement).toBeInstanceOf(Replacement);

      await expect(Promise.resolve().then(() => retired.run())).rejects.toThrow("has been disposed");
      expect(provider.requests).toHaveLength(0);
      expect(transcript.batchCount).toBe(0);
      expect(transcript.pending).toEqual([input]);

      await expect(replacement.run()).resolves.toBe("completed");
      expect(provider.requests).toHaveLength(1);
      const reply = transcript.pending.find((message) => message instanceof llm.AssistantMessage);
      expect(reply && llm.extractText(reply.content)).toBe("fresh reply");
    } finally {
      root.dispose();
    }
  } finally {
    await modules.close();
  }
});
