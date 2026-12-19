import { brand } from "@harness/brand";
import type { ModelId, ModelProviderId } from "@harness/model";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type AgentLoopModule = typeof import("../../packages/agent-loop/src/index.ts");
type AgentLoopSetupsModule = typeof import("../../packages/agent-loop/src/setups.ts");
type ContextModule = typeof import("../../packages/context/src/index.ts");
type DiModule = typeof import("../../packages/di/src/index.ts");
type LinkedTreeModule = typeof import("../../packages/linked-tree/src/index.ts");
type LlmModule = typeof import("../../packages/llm/src/index.ts");
type MockLlmModule = typeof import("../../packages/mock-llm/src/index.ts");
type ModelProviderModule = typeof import("../../packages/model-provider/src/index.ts");
type ModelSelectionModule = typeof import("../../packages/model-selection/src/index.ts");
type SqliteModule = typeof import("../../packages/sqlite/src/index.ts");

let harness: HarnessModules;
let agentLoop: AgentLoopModule;
let agentLoopSetups: AgentLoopSetupsModule;
let contextModule: ContextModule;
let di: DiModule;
let linkedTree: LinkedTreeModule;
let llm: LlmModule;
let mockLlm: MockLlmModule;
let modelProvider: ModelProviderModule;
let modelSelection: ModelSelectionModule;
let sqlite: SqliteModule;

beforeAll(async () => {
  harness = await createHarnessModules();
  [
    agentLoop,
    agentLoopSetups,
    contextModule,
    di,
    linkedTree,
    llm,
    mockLlm,
    modelProvider,
    modelSelection,
    sqlite,
  ] = await Promise.all([
    harness.load<AgentLoopModule>("/packages/agent-loop/src/index.ts"),
    harness.load<AgentLoopSetupsModule>("/packages/agent-loop/src/setups.ts"),
    harness.load<ContextModule>("/packages/context/src/index.ts"),
    harness.load<DiModule>("/packages/di/src/index.ts"),
    harness.load<LinkedTreeModule>("/packages/linked-tree/src/index.ts"),
    harness.load<LlmModule>("/packages/llm/src/index.ts"),
    harness.load<MockLlmModule>("/packages/mock-llm/src/index.ts"),
    harness.load<ModelProviderModule>("/packages/model-provider/src/index.ts"),
    harness.load<ModelSelectionModule>("/packages/model-selection/src/index.ts"),
    harness.load<SqliteModule>("/packages/sqlite/src/index.ts"),
  ]);
});

afterAll(async () => {
  await harness.close();
});

async function createScope() {
  const root = di.Scope.createRoot({ id: "unexpected-error-routing" });
  root.provideAll([
    di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
    linkedTree.LinkedTree,
    contextModule.Context,
    modelProvider.ModelProviderManager,
    modelSelection.ModelSelectionService,
    agentLoop.AgentLoop,
  ]);
  await root.ready();
  root.get(modelSelection.ModelSelectionService).select(brand<ModelId>("mock-model"));
  const providerScope = root
    .get(modelProvider.ModelProviderManager)
    .createProviderScope(brand<ModelProviderId>("mock"));
  providerScope.provide(
    modelProvider.ModelProvider,
    di.createDescriptor(mockLlm.ScriptedMockLlmProvider, {
      providerId: brand<ModelProviderId>("mock"),
      models: [{ id: "mock-model", name: "Mock", provider: "mock" }],
    }),
  );
  return {
    root,
    context: root.get(contextModule.Context),
    loop: root.get(agentLoop.AgentLoop),
    mock: providerScope.get(modelProvider.ModelProvider) as InstanceType<
      MockLlmModule["ScriptedMockLlmProvider"]
    >,
  };
}

function user(text: string) {
  return llm.UserMessage.create({
    content: [llm.TextBlock.create({ text })],
  });
}

describe("agent loop unexpected error routing", () => {
  it("stops after a constructMessages failure instead of letting the auto-run watcher retry", async () => {
    const opened = await createScope();
    try {
      let attempts = 0;
      opened.root.run(() => {
        opened.loop.hooks.constructMessages.use(async (input, next) => {
          attempts += 1;
          if (attempts === 1) throw new Error("construct boom");
          return next(input);
        });
      });
      opened.root.setup(() => agentLoopSetups.useAgentLoop());
      opened.mock.enqueue({ text: "should not be requested" });
      const input = user("hi");
      opened.context.pending.push(input);

      await expect
        .poll(() => opened.context.state.get(agentLoop.StopField) !== undefined || attempts > 1)
        .toBe(true);
      expect(opened.context.state.get(agentLoop.StopField)?.message).toBe("construct boom");
      expect(attempts).toBe(1);
      expect(opened.loop.shouldSend()).toBe(false);
      expect(opened.loop.isRunning.value).toBe(false);
      expect(opened.mock.requests).toHaveLength(0);
      expect(opened.context.length).toBe(0);
      expect(opened.context.pending.map(({ id }) => id)).toEqual([input.id]);
    } finally {
      opened.root.dispose();
    }
  });

  it("records an unexpected handleOutput failure as a stop record", async () => {
    const opened = await createScope();
    try {
      opened.root.run(() => {
        opened.loop.hooks.handleOutput.use(() => {
          throw new Error("output boom");
        });
      });
      opened.root.setup(() => agentLoopSetups.useAgentLoop());
      opened.mock.enqueue({ text: "reply" });
      opened.context.pending.push(user("hi"));

      await expect
        .poll(() => opened.context.state.get(agentLoop.StopField)?.message)
        .toBe("output boom");
      expect(opened.loop.shouldSend()).toBe(false);
      expect(opened.loop.isRunning.value).toBe(false);
      expect(opened.mock.requests).toHaveLength(1);
      expect(opened.context.length).toBe(2);
    } finally {
      opened.root.dispose();
    }
  });

  it("still records the stop when a handleError hook throws", async () => {
    const opened = await createScope();
    try {
      opened.root.run(() => {
        opened.loop.hooks.handleError.use(() => {
          throw new Error("error hook boom");
        });
      });
      opened.mock.enqueue({ error: { message: "provider boom" } });
      opened.context.pending.push(user("hi"));

      await expect(opened.loop.run()).rejects.toThrow("error hook boom");
      expect(opened.context.state.get(agentLoop.StopField)?.message).toBe("error hook boom");
      expect(opened.loop.shouldSend()).toBe(false);
    } finally {
      opened.root.dispose();
    }
  });
});
