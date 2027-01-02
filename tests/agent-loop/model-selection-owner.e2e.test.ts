import { expect, it } from "vite-plus/test";
import * as agent from "../../packages/agent-loop/src/index.ts";
import * as context from "../../packages/context/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as tree from "../../packages/linked-tree/src/index.ts";
import * as llm from "../../packages/llm/src/index.ts";
import * as mock from "../../packages/mock-llm/src/index.ts";
import * as providers from "../../packages/model-provider/src/index.ts";
import * as selection from "../../packages/model-selection/src/index.ts";
import * as sqlite from "../../packages/sqlite/src/index.ts";
import * as variants from "../../packages/variants/src/index.ts";
import * as modelInputModule from "../../packages/model-input/src/index.ts";

it("only explicit model selection changes affect an agent's requests", async () => {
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
        modelInputModule.ModelInput, agent.AgentLoop,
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
          .pending.push(llm.UserMessage.create({ content: [llm.TextBlock.create({ text })] }));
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
});
