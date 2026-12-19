import type { UseCompactionOptions } from "../../packages/pi-compaction/src/index.ts";
import type { MockStep } from "../../packages/mock-llm/src/index.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";

export async function createCompactionHarness() {
  const modules = await createHarnessModules();
  const [
    agent,
    pi,
    piSetups,
    compaction,
    context,
    size,
    di,
    llm,
    tree,
    mock,
    provider,
    selection,
    sqlite,
  ] = await Promise.all([
    modules.load<typeof import("../../packages/agent-loop/src/index.ts")>(
      "/packages/agent-loop/src/index.ts",
    ),
    modules.load<typeof import("../../packages/pi-compaction/src/index.ts")>(
      "/packages/pi-compaction/src/index.ts",
    ),
    modules.load<typeof import("../../packages/pi-compaction/src/setups.ts")>(
      "/packages/pi-compaction/src/setups.ts",
    ),
    modules.load<typeof import("../../packages/pi-compaction/src/index.ts")>(
      "/packages/pi-compaction/src/index.ts",
    ),
    modules.load<typeof import("../../packages/context/src/index.ts")>(
      "/packages/context/src/index.ts",
    ),
    modules.load<typeof import("../../packages/context-size/src/index.ts")>(
      "/packages/context-size/src/index.ts",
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

  async function open(options: UseCompactionOptions = {}, path = ":memory:", ...steps: MockStep[]) {
    const scope = di.createRootScope({ id: "pi-compaction" });
    scope.provideAll([
      di.createDescriptor(sqlite.SqliteService, { path }),
      tree.LinkedTree,
      provider.ModelProviderManager,
      size.ContextSizeService,
      selection.ModelSelectionService,
      context.Context,
      pi.PiCompactionService,
      agent.AgentLoop,
    ]);
    await scope.ready();
    scope.get(selection.ModelSelectionService).select("mock");
    const modelScope = scope.get(provider.ModelProviderManager).createProviderScope("mock");
    modelScope.provide(provider.ModelProvider, mock.ScriptedMockLlmProvider);
    await modelScope.ready();
    const model = modelScope.get(provider.ModelProvider) as InstanceType<
      typeof mock.ScriptedMockLlmProvider
    >;
    model.enqueue(...steps);
    scope.setup(() => {
      piSetups.useCompactionConstructMessagesHook(options);
      piSetups.useCompactionHandleErrorHook();
    });
    await scope.ready();
    return {
      scope,
      context: scope.get(context.Context),
      compaction: scope.get(pi.PiCompactionService),
      loop: scope.get(agent.AgentLoop),
      model,
      async close() {
        const database = scope.get(sqlite.SqliteService);
        scope.dispose();
        await database.close();
      },
    };
  }

  const user = (text: string) =>
    llm.UserMessage.create({ content: [llm.TextBlock.create({ text })] });
  return { agent, pi, compaction, llm, open, user, close: () => modules.close() };
}
