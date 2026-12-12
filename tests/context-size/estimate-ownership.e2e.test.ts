import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import type { Message as HarnessMessage } from "../../packages/llm/src/index.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("uses the current estimator on shared and reopened history without persisting estimates", async () => {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  const directory = mkdtempSync(join(artifacts, "context-size-estimates-"));
  const harness = await createHarnessModules();
  try {
    const [
      { AgentLoop },
      { Context },
      { ContextSizeService },
      { useContextSize },
      { createDescriptor, Scope },
      { LinkedTree },
      { Message, MessageMeta, TextBlock, UserMessage },
      { ScriptedMockLlmProvider },
      { ModelProvider, ModelProviderManager },
      { ModelSelectionService },
      { PiCompactionService },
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
      harness.load<typeof import("../../packages/pi-compaction/src/index.ts")>(
        "/packages/pi-compaction/src/index.ts",
      ),
      harness.load<typeof import("../../packages/sqlite/src/index.ts")>(
        "/packages/sqlite/src/index.ts",
      ),
    ]);
    class AlternateEstimate extends ContextSizeService {
      override estimate(message: HarnessMessage): number {
        return super.estimate(message) * 3;
      }
    }
    const openRuntime = () => {
      const root = Scope.createRoot();
      root.provideAll([
        LinkedTree,
        ModelProviderManager,
        createDescriptor(SqliteService, { path: join(directory, "history.sqlite") }),
      ]);
      const database = root.get(SqliteService);
      return {
        root,
        async close() {
          try {
            root.dispose();
          } finally {
            await database.close();
          }
        },
      };
    };
    const createAgent = async (
      root: ReturnType<typeof Scope.createRoot>,
      estimator: typeof ContextSizeService,
    ) => {
      const agent = root.createChild({ id: "session" });
      agent.provideAll([
        AgentLoop,
        PiCompactionService,
        [ContextSizeService, estimator],
        Context,
        ModelSelectionService,
      ]);
      agent.get(ModelSelectionService).select("mock");
      await agent.ready();
      return agent;
    };

    const first = openRuntime();
    try {
      const providerScope = first.root.get(ModelProviderManager).createProviderScope("mock");
      providerScope.provide(ModelProvider, createDescriptor(ScriptedMockLlmProvider));
      const provider = providerScope.get(ModelProvider) as InstanceType<
        typeof ScriptedMockLlmProvider
      >;
      provider.enqueue({
        text: "reply",
        usage: { inputTokens: 20, cacheReadTokens: 100_000, outputTokens: 7 },
      });
      const agent = await createAgent(first.root, ContextSizeService);
      agent.setup(useContextSize);
      await agent.ready();
      const alternate = first.root.createChild();
      alternate.provide(createDescriptor(AlternateEstimate));
      const context = agent.get(Context);
      const prompt = UserMessage.create({
        content: [TextBlock.create({ text: "0123456789abcdef" })],
      });
      const original = Message.serialize(prompt);
      context.pending.messages.push(prompt);

      expect(agent.get(ContextSizeService).sizeOf(prompt)).toBe(4);
      expect(alternate.get(ContextSizeService).sizeOf(prompt)).toBe(12);
      expect(Message.serialize(prompt)).toEqual(original);
      await agent.get(AgentLoop).run();
      context.pending.messages.push(
        UserMessage.create({
          content: [TextBlock.create({ text: "abcd" })],
          meta: new MessageMeta({ "core:context-size:estimated": 60 }),
        }),
      );
      context.batch();
      await first.root.get(SqliteService).flush();
    } finally {
      await first.close();
    }

    const reopened = openRuntime();
    try {
      const agent = await createAgent(reopened.root, AlternateEstimate);
      expect(await agent.get(PiCompactionService).estimateActiveSize()).toBe(12 + 7 + 3);
    } finally {
      await reopened.close();
    }
  } finally {
    await harness.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
