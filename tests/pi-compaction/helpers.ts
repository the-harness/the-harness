import * as agent from "../../packages/agent-loop/src/index.ts";
import * as size from "../../packages/context-size/src/index.ts";
import * as context from "../../packages/context/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as tree from "../../packages/linked-tree/src/index.ts";
import * as llm from "../../packages/llm/src/index.ts";
import * as mock from "../../packages/mock-llm/src/index.ts";
import type { MockStep } from "../../packages/mock-llm/src/index.ts";
import * as provider from "../../packages/model-provider/src/index.ts";
import * as selection from "../../packages/model-selection/src/index.ts";
import * as pi from "../../packages/pi-compaction/src/index.ts";
import * as piSetups from "../../packages/pi-compaction/src/setups.ts";
import * as sqlite from "../../packages/sqlite/src/index.ts";
import * as modelInputModule from "../../packages/model-input/src/index.ts";

interface HarnessOptions {
  readonly maxTokens?: number;
  readonly keepRecentTokens?: number;
  readonly backgroundTokens?: number;
}

export async function createCompactionHarness() {
  async function open(options: HarnessOptions = {}, path = ":memory:", ...steps: MockStep[]) {
    const scope = di.createRootScope({ id: "pi-compaction" });
    scope.provideAll([
      di.createDescriptor(sqlite.SqliteService, { path }),
      tree.LinkedTree,
      provider.ModelProviderManager,
      size.ContextSizeService,
      selection.ModelSelectionService,
      context.Context,
      pi.PiCompactionService,
      [modelInputModule.ModelInput, pi.PiModelInput],
      agent.AgentLoop,
    ]);
    await scope.ready();
    scope.get(selection.ModelSelectionService).select("mock");
    const modelScope = scope.get(provider.ModelProviderManager).createProviderScope("mock");
    modelScope.provide(provider.ModelProvider, mock.ScriptedMockLlmProvider);
    await modelScope.ready();
    const model = modelScope.get(provider.ModelProvider) as mock.ScriptedMockLlmProvider;
    model.enqueue(...steps);
    scope.setup(() => {
      const service = scope.get(pi.PiCompactionService);
      if (options.keepRecentTokens !== undefined) service.keepRecentTokens = options.keepRecentTokens;
      if (options.backgroundTokens !== undefined) service.backgroundTokens = options.backgroundTokens;
      service.hooks.maxTokens.use(() => options.maxTokens);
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
  return { agent, pi, compaction: pi, llm, open, user, async close() {} };
}
