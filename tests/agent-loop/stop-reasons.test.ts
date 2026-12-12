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

async function createScope() {
  const root = di.Scope.createRoot({ id: "stop-reasons" });
  root.provideAll([
    di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
    linkedTree.LinkedTree,
    contextModule.Context,
    modelProvider.ModelProviderManager,
    modelSelection.ModelSelectionService,
    toolCallModule.ToolCallService,
    agentLoop.AgentLoop,
  ]);
  await root.ready();
  root.get(modelSelection.ModelSelectionService).select("mock-model");
  const providerScope = root.get(modelProvider.ModelProviderManager).createProviderScope("mock");
  providerScope.provide(
    modelProvider.ModelProvider,
    di.createDescriptor(mockLlm.ScriptedMockLlmProvider, {
      providerId: "mock",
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
  return llm.UserMessage.create({ content: [llm.TextBlock.create({ text })] });
}

describe("agent loop stop reasons", () => {
  it("rejects reentry from the first constructMessages hook before consuming the input", async () => {
    const opened = await createScope();
    try {
      let observedRunning: boolean | undefined;
      let reentrantError: unknown;
      let reentrantRun: Promise<unknown> | undefined;
      opened.root.run(() =>
        opened.loop.hooks.constructMessages.use((ctx, next) => {
          if (observedRunning === undefined) {
            observedRunning = opened.loop.isRunning.value;
            reentrantRun = opened.loop.run().catch((error) => {
              reentrantError = error;
            });
          }
          return next(ctx);
        }),
      );
      opened.mock.enqueue({ text: "reply" });
      opened.context.pending.messages.push(user("one"));

      await opened.loop.run();
      await reentrantRun;
      expect(observedRunning).toBe(true);
      expect(reentrantError).toEqual(
        new Error("loop is already running for context 'stop-reasons'"),
      );
      expect(opened.loop.isRunning.value).toBe(false);
      expect(opened.mock.requests).toHaveLength(1);
    } finally {
      opened.root.dispose();
    }
  });

  it("aborts before checking input when a run observer disposes its scope", async () => {
    const opened = await createScope();
    try {
      const owner = opened.root.createChild();
      owner.provide(agentLoop.AgentLoop);
      const loop = owner.get(agentLoop.AgentLoop);
      opened.root.setup(() => {
        if (di.trackSetupDependency(() => loop.isRunning.value)) {
          owner.dispose();
        }
      });
      const input = user("retain this input");
      opened.context.pending.messages.push(input);

      await loop.run();
      expect(owner.isDisposed).toBe(true);
      expect(loop.isRunning.value).toBe(false);
      expect(opened.context.pending.index).toBe(0);
      expect(opened.context.pending).toEqual([input]);
      expect(opened.mock.requests).toHaveLength(0);
    } finally {
      opened.root.dispose();
    }
  });

  it("releases the active run when publishing it throws", async () => {
    const opened = await createScope();
    try {
      const owner = opened.root.createChild();
      owner.provide(agentLoop.AgentLoop);
      const loop = owner.get(agentLoop.AgentLoop);
      let reentered = false;
      opened.root.setup(() => {
        if (di.trackSetupDependency(() => loop.isRunning.value) && !reentered) {
          reentered = true;
          void loop.run().catch(() => {});
        }
      });
      const input = user("consume after the publication failure");
      opened.context.pending.messages.push(input);
      opened.mock.enqueue({ text: "reply" });

      await expect(Promise.resolve().then(() => loop.run())).rejects.toThrow(
        "loop is already running for context 'stop-reasons'",
      );
      expect(loop.isRunning.value).toBe(false);

      await loop.run();
      expect(opened.mock.requests).toHaveLength(1);
      expect(
        opened.mock.requests[0]!.request.messages.filter(
          (message) => message instanceof llm.UserMessage,
        ).map((message) => llm.extractText(message.content)),
      ).toEqual(["consume after the publication failure"]);
    } finally {
      opened.root.dispose();
    }
  });

  it("passes a max_tokens reply to handleOutput", async () => {
    const opened = await createScope();
    try {
      const errors: unknown[] = [];
      opened.root.run(() =>
        opened.loop.hooks.handleOutput.use(async (input, next) => {
          errors.push(input.response.error);
          await next();
        }),
      );
      opened.mock.enqueue({ text: "partial", stopReason: llm.MaxTokensErrorInfo.create({}) });
      opened.context.pending.messages.push(user("truncated request"));

      await opened.loop.run();
      expect(errors).toHaveLength(1);
      expect(errors[0]).toBeInstanceOf(llm.MaxTokensErrorInfo);
      expect(opened.context.pending.index).toBe(1);
      expect(
        opened.context.pending.messages.some((m) => m instanceof agentLoop.RunErrorMessage),
      ).toBe(false);
    } finally {
      opened.root.dispose();
    }
  });

  it("unbatches and records an unhandled provider error", async () => {
    const opened = await createScope();
    try {
      opened.mock.enqueue({ error: { message: "provider boom" } });
      opened.context.pending.messages.push(user("fails"));

      await opened.loop.run();
      expect(opened.context.pending.index).toBe(0);
      const records = opened.context.pending.messages.filter(
        (m) => m instanceof agentLoop.RunErrorMessage,
      ) as Array<InstanceType<AgentLoopModule["RunErrorMessage"]>>;
      expect(records.map((m) => m.error.message)).toEqual([
        expect.stringContaining("provider boom"),
      ]);
      expect(
        opened.context.pending.messages
          .filter((m) => m instanceof llm.UserMessage)
          .map((m) => llm.extractText(m.content)),
      ).toEqual(["fails"]);
    } finally {
      opened.root.dispose();
    }
  });
});
