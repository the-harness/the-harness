import { brand } from "@harness/brand";
import type { ModelId, ModelProviderId } from "@harness/model";
import { expect, it } from "vite-plus/test";
import { AgentLoop } from "../../packages/agent-loop/src/index.ts";
import { ContextSizeService } from "../../packages/context-size/src/index.ts";
import { useContextSize } from "../../packages/context-size/src/setups.ts";
import { Context } from "../../packages/context/src/index.ts";
import { Scope, createDescriptor } from "../../packages/di/src/index.ts";
import { LinkedTree } from "../../packages/linked-tree/src/index.ts";
import {
  AssistantMessage,
  CacheReadTokensField,
  InputTokensField,
  LlmUsage,
  OutputTokensField,
  TextBlock,
  UserMessage,
} from "../../packages/llm/src/index.ts";
import { ScriptedMockLlmProvider } from "../../packages/mock-llm/src/index.ts";
import { ModelProvider, ModelProviderManager } from "../../packages/model-provider/src/index.ts";
import { ModelSelectionService } from "../../packages/model-selection/src/index.ts";
import { SqliteService } from "../../packages/sqlite/src/index.ts";
import { ModelInput } from "../../packages/model-input/src/index.ts";

it("measures each assistant reply without counting its cached input again", async () => {
  const scope = Scope.createRoot();
  try {
    scope.provideAll([
      ModelInput, AgentLoop,
      Context,
      ContextSizeService,
      LinkedTree,
      ModelProviderManager,
      ModelSelectionService,
      createDescriptor(SqliteService, { path: ":memory:" }),
    ]);
    scope.get(ModelSelectionService).select(brand<ModelId>("mock"));
    const providerScope = scope
      .get(ModelProviderManager)
      .createProviderScope(brand<ModelProviderId>("mock"));
    providerScope.provide(ModelProvider, createDescriptor(ScriptedMockLlmProvider));
    const provider = providerScope.get(ModelProvider) as InstanceType<typeof ScriptedMockLlmProvider>;
    scope.setup(useContextSize);
    await scope.ready();
    const context = scope.get(Context);
    const loop = scope.get(AgentLoop);
    for (const outputTokens of [5, 7]) {
      provider.enqueue({
        text: "reply",
        usage: new LlmUsage()
          .set(InputTokensField, 20)
          .set(CacheReadTokensField, 100_000)
          .set(OutputTokensField, outputTokens),
      });
      context.pending.push(UserMessage.create({ content: [TextBlock.create({ text: "hello" })] }));
      await loop.run();
    }

    const messages = [...context.pending];
    for await (const { message } of context.readBackward()) messages.push(message);
    const size = scope.get(ContextSizeService);
    expect(
      messages
        .filter((message) => message instanceof AssistantMessage)
        .map((message) => size.sizeOf(message))
        .sort((a, b) => a - b),
    ).toEqual([5, 7]);
    await scope.get(SqliteService).flush();
  } finally {
    scope.dispose();
  }
});
