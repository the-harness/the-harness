import { brand } from "@harness/brand";
import type { ModelId, ModelProviderId } from "@harness/model";
import { expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("measures each assistant reply without counting its cached input again", async () => {
  const harness = await createHarnessModules();
  const [
    { AgentLoop },
    { Context },
    { ContextSizeService },
    { useContextSize },
    { createDescriptor, Scope },
    { LinkedTree },
    {
      AssistantMessage,
      CacheReadTokensField,
      InputTokensField,
      LlmUsage,
      OutputTokensField,
      TextBlock,
      UserMessage,
    },
    { ScriptedMockLlmProvider },
    { ModelProvider, ModelProviderManager },
    { ModelSelectionService },
    { SqliteService },
  ] = await Promise.all([
    harness.load<typeof import("../../packages/agent-loop/src/index.ts")>(
      "/packages/agent-loop/src/index.ts",
    ),
    harness.load<typeof import("../../packages/context/src/index.ts")>(
      "/packages/context/src/index.ts",
    ),
    harness.load<typeof import("../../packages/context-size/src/index.ts")>(
      "/packages/context-size/src/index.ts",
    ),
    harness.load<typeof import("../../packages/context-size/src/setups.ts")>(
      "/packages/context-size/src/setups.ts",
    ),
    harness.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
    harness.load<typeof import("../../packages/linked-tree/src/index.ts")>(
      "/packages/linked-tree/src/index.ts",
    ),
    harness.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
    harness.load<typeof import("../../packages/mock-llm/src/index.ts")>(
      "/packages/mock-llm/src/index.ts",
    ),
    harness.load<typeof import("../../packages/model-provider/src/index.ts")>(
      "/packages/model-provider/src/index.ts",
    ),
    harness.load<typeof import("../../packages/model-selection/src/index.ts")>(
      "/packages/model-selection/src/index.ts",
    ),
    harness.load<typeof import("../../packages/sqlite/src/index.ts")>(
      "/packages/sqlite/src/index.ts",
    ),
  ]);
  const scope = Scope.createRoot();
  try {
    scope.provideAll([
      AgentLoop,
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
    await harness.close();
  }
});
