import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type AgentLoopModule = typeof import("../../packages/agent-loop/src/index.ts");
type ContextModule = typeof import("../../packages/context/src/index.ts");
type DiModule = typeof import("../../packages/di/src/index.ts");
type LinkedTreeModule = typeof import("../../packages/linked-tree/src/index.ts");
type LlmModule = typeof import("../../packages/llm/src/index.ts");
type MockLlmModule = typeof import("../../packages/mock-llm/src/index.ts");
type ModelProviderModule = typeof import("../../packages/model-provider/src/index.ts");
type ModelSelectionModule = typeof import("../../packages/model-selection/src/index.ts");
type SqliteModule = typeof import("../../packages/sqlite/src/index.ts");
type ToolCallModule = typeof import("../../packages/tool-call/src/index.ts");

let harness: HarnessModules;
let agentLoop: AgentLoopModule;
let contextModule: ContextModule;
let di: DiModule;
let linkedTree: LinkedTreeModule;
let llm: LlmModule;
let mockLlm: MockLlmModule;
let modelProvider: ModelProviderModule;
let modelSelection: ModelSelectionModule;
let sqlite: SqliteModule;
let toolCallModule: ToolCallModule;

beforeAll(async () => {
  harness = await createHarnessModules();
  [
    agentLoop,
    contextModule,
    di,
    linkedTree,
    llm,
    mockLlm,
    modelProvider,
    modelSelection,
    sqlite,
    toolCallModule,
  ] = await Promise.all([
    harness.load<AgentLoopModule>("/packages/agent-loop/src/index.ts"),
    harness.load<ContextModule>("/packages/context/src/index.ts"),
    harness.load<DiModule>("/packages/di/src/index.ts"),
    harness.load<LinkedTreeModule>("/packages/linked-tree/src/index.ts"),
    harness.load<LlmModule>("/packages/llm/src/index.ts"),
    harness.load<MockLlmModule>("/packages/mock-llm/src/index.ts"),
    harness.load<ModelProviderModule>("/packages/model-provider/src/index.ts"),
    harness.load<ModelSelectionModule>("/packages/model-selection/src/index.ts"),
    harness.load<SqliteModule>("/packages/sqlite/src/index.ts"),
    harness.load<ToolCallModule>("/packages/tool-call/src/index.ts"),
  ]);
});

afterAll(async () => {
  await harness.close();
});

function createScope() {
  const root = di.createRootScope();
  root.provideAll([
    di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
    linkedTree.LinkedTree,
    di.createDescriptor(contextModule.Context, { id: "stop-reasons" }),
    modelProvider.ModelProviderManager,
    llm.LlmService,
    di.createDescriptor(modelSelection.ModelSelectionService, {
      provider: "mock",
      model: "mock-model",
    }),
    toolCallModule.ToolCallService,
    agentLoop.AgentLoop,
  ]);
  const providerScope = root.get(modelProvider.ModelProviderManager).create({ id: "mock" });
  providerScope.provide(
    llm.LlmProvider,
    di.createDescriptor(mockLlm.ScriptedMockLlmProvider, {
      providerId: "mock",
      models: [{ id: "mock-model", name: "Mock", provider: "mock" }],
    }),
  );
  return {
    root,
    context: root.get(contextModule.Context),
    loop: root.get(agentLoop.AgentLoop),
    mock: providerScope.get(llm.LlmProvider) as InstanceType<
      MockLlmModule["ScriptedMockLlmProvider"]
    >,
  };
}

function user(text: string) {
  return llm.UserMessage.create({ content: [llm.TextBlock.create({ text })] });
}

describe("agent loop stop reasons", () => {
  it("rejects reentry from the first shouldSend hook before consuming the input", async () => {
    const opened = createScope();
    try {
      let observedRunning: boolean | undefined;
      let reentrantError: unknown;
      let reentrantRun: Promise<unknown> | undefined;
      opened.root.run(() =>
        opened.loop.hooks.shouldSend.use((_input, next) => {
          if (observedRunning === undefined) {
            observedRunning = opened.loop.isRunning;
            try {
              reentrantRun = opened.loop.run();
            } catch (error) {
              reentrantError = error;
            }
          }
          return next();
        }),
      );
      opened.mock.enqueue({ text: "reply" });
      opened.context.pending.push(user("one"));

      expect(await opened.loop.run()).toBe("completed");
      await reentrantRun;
      expect(observedRunning).toBe(true);
      expect(reentrantError).toEqual(new Error("loop is already running for context 'stop-reasons'"));
      expect(opened.loop.isRunning).toBe(false);
      expect(opened.mock.requests).toHaveLength(1);
    } finally {
      opened.root.dispose();
    }
  });

  it("aborts before checking input when a run observer disposes its scope", async () => {
    const opened = createScope();
    try {
      const owner = opened.root.createChild();
      owner.provide(agentLoop.AgentLoop);
      const loop = owner.get(agentLoop.AgentLoop);
      let sendChecks = 0;
      opened.root.run(() =>
        loop.hooks.shouldSend.use((_input, next) => {
          sendChecks += 1;
          return next();
        }),
      );
      opened.root.setup(() => {
        if (di.trackSetupDependency(() => loop.isRunning)) {
          owner.dispose();
        }
      });
      const input = user("retain this input");
      opened.context.pending.push(input);

      expect(await loop.run()).toBe("aborted");
      expect(owner.isDisposed).toBe(true);
      expect(loop.isRunning).toBe(false);
      expect(sendChecks).toBe(0);
      expect(opened.context.batchCount).toBe(0);
      expect(opened.context.pending).toEqual([input]);
      expect(opened.mock.requests).toHaveLength(0);
    } finally {
      opened.root.dispose();
    }
  });

  it("releases the active run when publishing it throws", async () => {
    const opened = createScope();
    try {
      const owner = opened.root.createChild();
      owner.provide(agentLoop.AgentLoop);
      const loop = owner.get(agentLoop.AgentLoop);
      let reentered = false;
      opened.root.setup(() => {
        if (di.trackSetupDependency(() => loop.isRunning) && !reentered) {
          reentered = true;
          loop.run();
        }
      });
      const input = user("consume after the publication failure");
      opened.context.pending.push(input);
      opened.mock.enqueue({ text: "reply" });

      await expect(loop.run()).rejects.toThrow(
        "loop is already running for context 'stop-reasons'",
      );
      expect(loop.isRunning).toBe(false);

      expect(await loop.run()).toBe("completed");
      expect(opened.mock.requests).toHaveLength(1);
      expect(
        opened.mock.requests[0]!.request.messages
          .filter((message) => message instanceof llm.UserMessage)
          .map((message) => llm.extractText(message.content)),
      ).toEqual(["consume after the publication failure"]);
    } finally {
      opened.root.dispose();
    }
  });

  it("returns max_tokens and restores the uncommitted user input", async () => {
    const opened = createScope();
    try {
      opened.mock.enqueue({ text: "partial", stopReason: "max_tokens" });
      opened.context.pending.push(user("truncated request"));

      expect(await opened.loop.run()).toBe("max_tokens");
      expect(opened.context.batchCount).toBe(0);
      expect(
        opened.context.pending
          .filter((m) => m instanceof llm.UserMessage)
          .map((m) => llm.extractText(m.content)),
      ).toEqual(["truncated request"]);
    } finally {
      opened.root.dispose();
    }
  });

  it("unbatches and rejects when a provider error is unhandled", async () => {
    const opened = createScope();
    try {
      opened.mock.enqueue({ error: { message: "provider boom" } });
      opened.context.pending.push(user("fails"));

      await expect(opened.loop.run()).rejects.toThrow("provider boom");
      expect(opened.context.batchCount).toBe(0);
      expect(
        opened.context.pending
          .filter((m) => m instanceof llm.UserMessage)
          .map((m) => llm.extractText(m.content)),
      ).toEqual(["fails"]);
    } finally {
      opened.root.dispose();
    }
  });
});
