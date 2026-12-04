import { expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("only explicit model selection changes affect an agent's requests", async () => {
  const modules = await createHarnessModules();
  try {
    const [agent, context, di, llm, mock, providers, selection, sqlite, tree] = await Promise.all([
      modules.load<typeof import("../../packages/agent-loop/src/index.ts")>(
        "/packages/agent-loop/src/index.ts",
      ),
      modules.load<typeof import("../../packages/context/src/index.ts")>(
        "/packages/context/src/index.ts",
      ),
      modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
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
      modules.load<typeof import("../../packages/linked-tree/src/index.ts")>(
        "/packages/linked-tree/src/index.ts",
      ),
    ]);
    const root = di.createRootScope();
    try {
      root.provideAll([
        di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
        tree.LinkedTree,
        providers.ModelProviderManager,
        llm.LlmService,
      ]);
      const providerScope = root.get(providers.ModelProviderManager).create({ id: "mock" });
      providerScope.provide(
        llm.LlmProvider,
        di.createDescriptor(mock.ScriptedMockLlmProvider, {
          models: [{ id: "first" }, { id: "second" }],
          handler: () => "reply",
        }),
      );
      const provider = providerScope.get(llm.LlmProvider) as InstanceType<
        typeof mock.ScriptedMockLlmProvider
      >;
      const initial = { provider: "mock", model: "first", temperature: 0.2 };
      const session = root.createChild({ id: "session" });
      session.provideAll([
        di.createDescriptor(context.Context, { id: "session" }),
        di.createDescriptor(selection.ModelSelectionService, initial),
        agent.AgentLoop,
      ]);
      const service = session.get(selection.ModelSelectionService);
      const observed: string[] = [];
      session.setup(() => {
        observed.push(di.trackSetupDependency(() => service.current.model));
      });
      const run = async (text: string) => {
        session.get(context.Context).pending.push(
          llm.UserMessage.create({ content: [llm.TextBlock.create({ text })] }),
        );
        await expect(session.get(agent.AgentLoop).run()).resolves.toBe("completed");
      };

      initial.model = "second";
      await run("first question");

      const next = { provider: "mock", model: "second", temperature: 0.7 };
      service.select(next);
      next.temperature = 1;
      expect(Reflect.set(service.current, "model", "first")).toBe(false);
      await run("second question");

      expect(observed).toEqual(["first", "second"]);
      expect(provider.requests.map(({ request }) => [request.model, request.temperature])).toEqual([
        ["first", 0.2],
        ["second", 0.7],
      ]);
    } finally {
      root.dispose();
    }
  } finally {
    await modules.close();
  }
});
