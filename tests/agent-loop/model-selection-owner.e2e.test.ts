import { expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("only explicit model selection changes affect an agent's requests", async () => {
  const modules = await createHarnessModules();
  try {
    const [agent, context, di, llm, mock, providers, selection, sqlite, tree, variants] =
      await Promise.all([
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
        modules.load<typeof import("../../packages/variants/src/index.ts")>(
          "/packages/variants/src/index.ts",
        ),
      ]);
    const root = di.Scope.createRoot();
    try {
      root.provideAll([
        di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
        tree.LinkedTree,
        providers.ModelProviderManager,
      ]);
      const providerScope = root.get(providers.ModelProviderManager).createProviderScope("mock");
      providerScope.provide(
        providers.ModelProvider,
        di.createDescriptor(mock.ScriptedMockLlmProvider, {
          models: [{ id: "first" }, { id: "second" }],
          handler: () => "reply",
        }),
      );
      const provider = providerScope.get(providers.ModelProvider) as InstanceType<
        typeof mock.ScriptedMockLlmProvider
      >;
      const session = root.createChild({ id: "session" });
      session.provideAll([
        context.Context,
        selection.ModelSelectionService,
        agent.AgentLoop,
      ]);
      await session.ready();
      const service = session.get(selection.ModelSelectionService);
      service.select("first");
      service.modelScope?.get(variants.ExtensibleFields).set(selection.ReasoningField, "low");
      const observed: string[] = [];
      session.setup(() => {
        observed.push(di.trackSetupDependency(() => service.current ?? ""));
      });
      const run = async (text: string) => {
        session
          .get(context.Context)
          .pending.messages.push(llm.UserMessage.create({ content: [llm.TextBlock.create({ text })] }));
        await session.get(agent.AgentLoop).run();
      };

      await run("first question");

      service.select("second");
      service.modelScope?.get(variants.ExtensibleFields).set(selection.ReasoningField, "high");
      await run("second question");

      // Switching back to "first" keeps its session-scoped ModelOptions intact.
      service.select("first");
      await run("third question");

      expect(observed).toEqual(["first", "second", "first"]);
      expect(
        provider.requests.map(({ request }) => [
          request.model,
          request.options?.get(selection.ReasoningField),
        ]),
      ).toEqual([
        ["first", "low"],
        ["second", "high"],
        ["first", "low"],
      ]);
    } finally {
      root.dispose();
    }
  } finally {
    await modules.close();
  }
});
