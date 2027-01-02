import * as agent from "../../packages/agent-loop/src/index.ts";
import * as codex from "../../packages/codex-compaction/src/index.ts";
import type { CodexCompactionOptions } from "../../packages/codex-compaction/src/index.ts";
import * as codexSetups from "../../packages/codex-compaction/src/setups.ts";
import * as size from "../../packages/context-size/src/index.ts";
import * as context from "../../packages/context/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as tree from "../../packages/linked-tree/src/index.ts";
import * as llm from "../../packages/llm/src/index.ts";
import * as mock from "../../packages/mock-llm/src/index.ts";
import type { MockStep } from "../../packages/mock-llm/src/index.ts";
import * as modelProvider from "../../packages/model-provider/src/index.ts";
import * as selection from "../../packages/model-selection/src/index.ts";
import * as compaction from "../../packages/pi-compaction/src/index.ts";
import * as sqlite from "../../packages/sqlite/src/index.ts";
import * as modelInputModule from "../../packages/model-input/src/index.ts";

interface HarnessOptions extends CodexCompactionOptions {
  readonly maxTokens?: number;
  readonly baseInstructions?: () => string | undefined;
}

export async function createCompactionHarness() {
  async function open(options: HarnessOptions = {}, path = ":memory:", ...steps: MockStep[]) {
    const scope = di.Scope.createRoot({ id: "codex-compaction" });
    scope.provideAll([
      di.createDescriptor(sqlite.SqliteService, { path }),
      tree.LinkedTree,
      modelProvider.ModelProviderManager,
      size.ContextSizeService,
      selection.ModelSelectionService,
      context.Context,
      di.createDescriptor(codex.CodexCompactionService, {
        compactPrompt: options.compactPrompt,
        keepRecentUserTokens: options.keepRecentUserTokens,
      }),
      [modelInputModule.ModelInput, codex.CodexModelInput],
      agent.AgentLoop,
    ]);
    scope.get(selection.ModelSelectionService).select("mock");
    const modelScope = scope.get(modelProvider.ModelProviderManager).createProviderScope("mock");
    modelScope.provide(modelProvider.ModelProvider, mock.ScriptedMockLlmProvider);
    const model = modelScope.get(modelProvider.ModelProvider) as mock.ScriptedMockLlmProvider;
    model.enqueue(...steps);
    scope.setup(() => {
      const service = scope.get(codex.CodexCompactionService);
      service.hooks.maxTokens.use(() => options.maxTokens);
      if (options.baseInstructions) service.hooks.baseInstructions.use(options.baseInstructions);
      codexSetups.useCodexCompactionHandleErrorHook();
    });
    await scope.ready();
    return {
      scope,
      context: scope.get(context.Context),
      compaction: scope.get(codex.CodexCompactionService),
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
  return { agent, codex, compaction, llm, open, user, async close() {} };
}
