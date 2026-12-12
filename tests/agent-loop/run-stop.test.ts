import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import type { Scope } from "../../packages/di/src/index.ts";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type AgentLoopModule = typeof import("../../packages/agent-loop/src/index.ts");
type ContextModule = typeof import("../../packages/context/src/index.ts");
type DiModule = typeof import("../../packages/di/src/index.ts");
type LinkedTreeModule = typeof import("../../packages/linked-tree/src/index.ts");
type LlmModule = typeof import("../../packages/llm/src/index.ts");
type MockModule = typeof import("../../packages/mock-llm/src/index.ts");
type ModelModule = typeof import("../../packages/model/src/index.ts");
type ModelProviderModule = typeof import("../../packages/model-provider/src/index.ts");
type ModelSelectionModule = typeof import("../../packages/model-selection/src/index.ts");
type SqliteModule = typeof import("../../packages/sqlite/src/index.ts");
type ReactivityModule = typeof import("reactivity");

let harness: HarnessModules;
let agentLoop: AgentLoopModule;
let contextModule: ContextModule;
let di: DiModule;
let linkedTree: LinkedTreeModule;
let llm: LlmModule;
let mock: MockModule;
let modelModule: ModelModule;
let modelProvider: ModelProviderModule;
let modelSelection: ModelSelectionModule;
let sqlite: SqliteModule;
let reactivity: ReactivityModule;
let tempDir: string;
let constructionScope: Scope;
let MockModelSelectionService: new () => InstanceType<
  ModelSelectionModule["ModelSelectionService"]
> & {
  provider: InstanceType<MockModule["ScriptedMockLlmProvider"]>;
};

beforeAll(async () => {
  harness = await createHarnessModules();
  [
    agentLoop,
    contextModule,
    di,
    linkedTree,
    llm,
    mock,
    modelModule,
    modelProvider,
    modelSelection,
    sqlite,
    reactivity,
  ] = await Promise.all([
    harness.load<AgentLoopModule>("/packages/agent-loop/src/index.ts"),
    harness.load<ContextModule>("/packages/context/src/index.ts"),
    harness.load<DiModule>("/packages/di/src/index.ts"),
    harness.load<LinkedTreeModule>("/packages/linked-tree/src/index.ts"),
    harness.load<LlmModule>("/packages/llm/src/index.ts"),
    harness.load<MockModule>("/packages/mock-llm/src/index.ts"),
    harness.load<ModelModule>("/packages/model/src/index.ts"),
    harness.load<ModelProviderModule>("/packages/model-provider/src/index.ts"),
    harness.load<ModelSelectionModule>("/packages/model-selection/src/index.ts"),
    harness.load<SqliteModule>("/packages/sqlite/src/index.ts"),
    harness.load<ReactivityModule>("/packages/llm/node_modules/reactivity/dist/index.js"),
  ]);
  MockModelSelectionService = class extends modelSelection.ModelSelectionService {
    provider!: InstanceType<MockModule["ScriptedMockLlmProvider"]>;
    readonly #owner = di.inject(di.CurrentScope);
    #modelScope: Scope | undefined;

    override get modelScope() {
      if (this.#modelScope === undefined || this.#modelScope.isDisposed) {
        const child = this.#owner.createChild({ id: "mock" });
        child.setup(() => this.provider.setupModel("mock"));
        this.#modelScope = child;
      }
      return this.#modelScope;
    }
  };
  tempDir = mkdtempSync(join(tmpdir(), "harness-run-stop-"));
  constructionScope = di.Scope.createRoot({ id: "run-stop-construction" });
});

afterAll(async () => {
  constructionScope.dispose();
  rmSync(tempDir, { recursive: true, force: true });
  await harness.close();
});

async function openRuntime(
  dbPath: string,
  provider: InstanceType<MockModule["ScriptedMockLlmProvider"]>,
) {
  const sessionId = "run-stop-session";
  const scope = di.Scope.createRoot({ id: sessionId });
  scope.provideAll([
    di.createDescriptor(sqlite.SqliteService, { path: dbPath }),
    linkedTree.LinkedTree,
    contextModule.Context,
    modelProvider.ModelProviderManager,
    [modelSelection.ModelSelectionService, MockModelSelectionService],
    agentLoop.AgentLoop,
  ]);
  await scope.ready();
  const selection = scope.get(modelSelection.ModelSelectionService) as InstanceType<
    typeof MockModelSelectionService
  >;
  selection.provider = provider;
  selection.select("mock");
  return {
    scope,
    sessionId,
    context: scope.get(contextModule.Context),
    loop: scope.get(agentLoop.AgentLoop),
    sqliteService: scope.get(sqlite.SqliteService),
    async close() {
      await this.sqliteService.close();
      scope.dispose();
    },
  };
}

function newMock(): InstanceType<MockModule["ScriptedMockLlmProvider"]> {
  return constructionScope.createInstance(mock.ScriptedMockLlmProvider, {
    providerId: "mock",
    models: [{ id: "mock", name: "Mock" }],
  });
}

function stopMessages(context: InstanceType<ContextModule["Context"]>) {
  return context.pending.messages.filter((message) => message instanceof agentLoop.RunErrorMessage) as Array<
    InstanceType<AgentLoopModule["RunErrorMessage"]>
  >;
}

describe("agent loop run stop records", () => {
  it("records no stop after a completed assistant reply", async () => {
    const provider = newMock();
    provider.enqueue({ text: "hello" });
    const runtime = await openRuntime(":memory:", provider);
    try {
      runtime.context.pending.messages.push(
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "hi" })] }),
      );
      await runtime.loop.run();
      expect(provider.requests).toHaveLength(1);

      expect(stopMessages(runtime.context)).toEqual([]);
      expect(runtime.context.pending.messages.filter((m) => m instanceof llm.AssistantMessage)).toHaveLength(
        1,
      );
      expect(runtime.context.pending.messages.some((m) => m instanceof llm.UserMessage)).toBe(false);
    } finally {
      await runtime.close();
    }
  });

  it("tracks isRunning reactively across a run", async () => {
    const provider = newMock();
    provider.enqueue({ text: "hello" });
    const runtime = await openRuntime(":memory:", provider);
    const observed: boolean[] = [];
    const stop = reactivity.watchSyncEffect(() => {
      observed.push(runtime.loop.isRunning.value);
    });
    try {
      runtime.context.pending.messages.push(
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "hi" })] }),
      );
      await runtime.loop.run();
      expect(observed).toEqual([false, true, false]);
    } finally {
      stop();
      await runtime.close();
    }
  });

  it("records aborted when the run is cancelled while streaming", async () => {
    const provider = newMock();
    provider.enqueue(async (ctx) => {
      await ctx.waitForAbort();
      return { text: "never delivered" };
    });
    const runtime = await openRuntime(":memory:", provider);
    try {
      runtime.context.pending.messages.push(
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "hi" })] }),
      );
      const running = runtime.loop.run();
      await provider.waitForRequest(1);
      runtime.loop.abort(llm.AbortedErrorInfo.create({}));
      await running;
      const stops = stopMessages(runtime.context);
      expect(stops).toHaveLength(1);
      expect(stops[0]!.error).toBeInstanceOf(llm.AbortedErrorInfo);
      expect(runtime.context.pending.messages.filter((m) => m instanceof llm.UserMessage)).toHaveLength(1);
    } finally {
      await runtime.close();
    }
  });

  it.each(["resolved", "rejected", "retired"] as const)(
    "preserves abort history when the context transform is %s",
    async (disposition) => {
      const dbPath = join(tempDir, `abort-${disposition}.db`);
      const provider = newMock();
      const writer = await openRuntime(dbPath, provider);
      const input = llm.UserMessage.create({
        content: [llm.TextBlock.create({ text: "Keep this input" })],
      });
      const assertContext = (value: InstanceType<ContextModule["Context"]>) => {
        expect(value.pending.index).toBe(0);
        const users = value.pending.messages.filter((message) => message instanceof llm.UserMessage);
        expect(users.map((message) => message.id)).toEqual([input.id]);
        const stops = stopMessages(value);
        if (disposition === "retired") {
          expect(stops).toEqual([]);
        } else {
          expect(stops).toHaveLength(1);
          expect(stops[0]!.error).toBeInstanceOf(llm.AbortedErrorInfo);
        }
        for (const stop of stops) expect(stop.meta.get(agentLoop.SupplementaryField)).toBe(true);
      };
      try {
        const entered = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        writer.scope.setup(() => {
          writer.loop.hooks.batchMessages.use(async (messages, next) => {
            entered.resolve();
            await release.promise;
            if (disposition === "rejected") throw new Error("Transform cancelled");
            return next(messages);
          });
        });
        writer.context.pending.messages.push(input);
        const run = writer.loop.run();
        await entered.promise;
        let replaced: number | undefined;
        if (disposition === "retired") {
          class Replacement extends agentLoop.AgentLoop {}
          replaced = di.replaceService(agentLoop.AgentLoop, Replacement);
        } else {
          writer.loop.abort(llm.AbortedErrorInfo.create({}));
        }
        release.resolve();
        await run;
        if (disposition === "retired") expect(replaced).toBe(1);
        expect(provider.requests).toHaveLength(0);
        assertContext(writer.context);
      } finally {
        await writer.close();
      }

      const reader = await openRuntime(dbPath, newMock());
      try {
        assertContext(reader.context);
      } finally {
        await reader.close();
      }
    },
  );

  it("persists the run error record with its variant chain across a context reload", async () => {
    const dbPath = join(tempDir, "run-stop.db");
    const provider = newMock();
    provider.enqueue({ error: { message: "persisted failure" } });
    const first = await openRuntime(dbPath, provider);
    const input = llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "hi" })] });
    first.context.pending.messages.push(input);
    await first.loop.run();
    await first.close();

    const original = stopMessages(first.context)[0]!;
    expect(original.id).toBeTruthy();

    const second = await openRuntime(dbPath, newMock());
    try {
      const restored = stopMessages(second.context);
      expect(restored).toHaveLength(1);
      expect(restored[0]).toBeInstanceOf(agentLoop.RunErrorMessage);
      expect(restored[0]!.error).toBeInstanceOf(llm.UnknownErrorInfo);
      expect(restored[0]!.error.message).toContain("persisted failure");
      expect(restored[0]!.meta.get(agentLoop.SupplementaryField)).toBe(true);
      expect(second.context.pending.index).toBe(0);
      expect(second.context.pending.messages.map(({ id }) => id)).toEqual([input.id, original.id]);
    } finally {
      await second.close();
    }
  });
});
