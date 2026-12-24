import { brand } from "@harness/brand";
import type { ModelProviderId } from "@harness/model";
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
    private readonly owner = di.inject(di.CurrentScope);
    private _modelScope: Scope | undefined;

    override get modelScope() {
      if (this._modelScope === undefined || this._modelScope.isDisposed) {
        const child = this.owner.createChild({ id: "mock" });
        child.setup(() => this.provider.setupModel("mock"));
        this._modelScope = child;
      }
      return this._modelScope;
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

function openContext(dbPath: string) {
  const scope = di.Scope.createRoot({ id: "run-stop-session" });
  scope.provideAll([
    di.createDescriptor(sqlite.SqliteService, { path: dbPath }),
    linkedTree.LinkedTree,
    contextModule.Context,
  ]);
  return {
    scope,
    async open() {
      await scope.ready();
      return {
        context: scope.get(contextModule.Context),
        sqliteService: scope.get(sqlite.SqliteService),
      };
    },
  };
}

function newMock(): InstanceType<MockModule["ScriptedMockLlmProvider"]> {
  return constructionScope.createInstance(mock.ScriptedMockLlmProvider, {
    providerId: brand<ModelProviderId>("mock"),
    models: [{ id: "mock", name: "Mock" }],
  });
}

function stopOf(context: InstanceType<ContextModule["Context"]>) {
  return context.state.get(agentLoop.StopField);
}

function text(message: InstanceType<LlmModule["Message"]> | null | undefined): string | undefined {
  return message ? llm.extractText((message as InstanceType<LlmModule["ContentMessage"]>).content) : undefined;
}

describe("agent loop run stop records", () => {
  it("records no stop after a completed assistant reply", async () => {
    const provider = newMock();
    provider.enqueue({ text: "hello" });
    const runtime = await openRuntime(":memory:", provider);
    try {
      runtime.context.pending.push(
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "hi" })] }),
      );
      await runtime.loop.run();
      expect(provider.requests).toHaveLength(1);

      expect(stopOf(runtime.context)).toBeUndefined();
      expect(runtime.context.length).toBe(2);
      expect(runtime.context.head).toBeInstanceOf(llm.AssistantMessage);
      expect(runtime.context.head?.meta.get(llm.IncompleteField)).toBeUndefined();
      expect(runtime.context.pending).toEqual([]);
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
      runtime.context.pending.push(
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "hi" })] }),
      );
      await runtime.loop.run();
      expect(observed).toEqual([false, true, false]);
    } finally {
      stop();
      await runtime.close();
    }
  });

  it("records aborted and returns the input to pending when cancelled before any text", async () => {
    const provider = newMock();
    provider.enqueue(async (ctx) => {
      await ctx.waitForAbort();
      return { text: "never delivered" };
    });
    const runtime = await openRuntime(":memory:", provider);
    try {
      const input = llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "hi" })] });
      runtime.context.pending.push(input);
      const running = runtime.loop.run();
      await provider.waitForRequest(1);
      runtime.loop.abort(llm.AbortedErrorInfo.create({}));
      await running;
      expect(stopOf(runtime.context)).toBeInstanceOf(llm.AbortedErrorInfo);
      expect(runtime.context.length).toBe(0);
      expect(runtime.context.pending).toEqual([input]);
      expect(runtime.loop.shouldSend()).toBe(false);
      runtime.context.state.delete(agentLoop.StopField);
      expect(runtime.loop.shouldSend()).toBe(true);
    } finally {
      await runtime.close();
    }
  });

  it("keeps the streamed text as an incomplete reply when cancelled mid-stream", async () => {
    const dbPath = join(tempDir, "abort-partial.db");
    const provider = newMock();
    provider.enqueue(async (ctx) => {
      ctx.text("partial answer");
      await ctx.flush();
      ctx.toolCall("echo", { value: "never executed" });
      await ctx.flush();
      await ctx.waitForAbort();
    });
    const input = llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "hi" })] });
    const assertContext = (value: InstanceType<ContextModule["Context"]>) => {
      expect(value.length).toBe(2);
      const reply = value.head;
      expect(reply).toBeInstanceOf(llm.AssistantMessage);
      expect(text(reply)).toBe("partial answer");
      expect((reply as InstanceType<LlmModule["AssistantMessage"]>).content).toHaveLength(1);
      expect(reply?.meta.get(llm.IncompleteField)).toBeInstanceOf(llm.AbortedErrorInfo);
      expect(value.pending).toEqual([]);
      expect(stopOf(value)).toBeInstanceOf(llm.AbortedErrorInfo);
    };
    const writer = await openRuntime(dbPath, provider);
    try {
      writer.context.pending.push(input);
      const running = writer.loop.run();
      await expect
        .poll(() => {
          const draft = writer.context.pending.find((message) =>
            agentLoop.isInFlightDraft(message),
          );
          return (
            draft instanceof llm.AssistantMessage &&
            draft.content.some((block) => block instanceof llm.ToolCallBlock)
          );
        })
        .toBe(true);
      writer.loop.abort(llm.AbortedErrorInfo.create({}));
      await running;
      assertContext(writer.context);
    } finally {
      await writer.close();
    }

    const reader = await openRuntime(dbPath, newMock());
    try {
      assertContext(reader.context);
      expect(reader.loop.shouldSend()).toBe(false);
    } finally {
      await reader.close();
    }
  });

  it("keeps the text a previous process left streaming as an incomplete reply", async () => {
    const dbPath = join(tempDir, "restart-partial.db");
    const gate = new mock.MockGate();
    const provider = newMock();
    provider.enqueue(async (ctx) => {
      ctx.text("half an answer");
      await ctx.flush();
      await gate.wait(ctx.signal);
      return "";
    });
    const input = llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "hi" })] });
    const writer = await openRuntime(dbPath, provider);
    try {
      writer.context.pending.push(input);
      void writer.loop.run().catch(() => {});
      await gate.arrived;
      await expect
        .poll(() => {
          const draft = writer.context.pending.find((message) =>
            agentLoop.isInFlightDraft(message),
          );
          return text(draft);
        })
        .toBe("half an answer");
      await writer.sqliteService.flush();
      // Drops the process without letting the run settle.
      await writer.sqliteService.close();
    } finally {
      gate.release();
      writer.scope.dispose();
    }

    const reader = await openRuntime(dbPath, newMock());
    try {
      expect(reader.context.length).toBe(2);
      expect(text(reader.context.head)).toBe("half an answer");
      expect(reader.context.head?.meta.get(llm.IncompleteField)).toBeInstanceOf(llm.AbortedErrorInfo);
      expect(stopOf(reader.context)).toBeUndefined();
      expect(reader.loop.shouldSend()).toBe(false);
    } finally {
      await reader.close();
    }
  });

  it("drops a draft the previous process left without text and returns the input", async () => {
    const dbPath = join(tempDir, "restart-empty.db");
    const gate = new mock.MockGate();
    const provider = newMock();
    provider.enqueue(async (ctx) => {
      ctx.toolCall("echo", { value: "unfinished" });
      await ctx.flush();
      await gate.wait(ctx.signal);
      return "";
    });
    const input = llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "hi" })] });
    const writer = await openRuntime(dbPath, provider);
    try {
      writer.context.pending.push(input);
      void writer.loop.run().catch(() => {});
      await gate.arrived;
      await expect
        .poll(() => writer.context.pending.some((message) => agentLoop.isInFlightDraft(message)))
        .toBe(true);
      await writer.sqliteService.flush();
      await writer.sqliteService.close();
    } finally {
      gate.release();
      writer.scope.dispose();
    }

    const reader = await openRuntime(dbPath, newMock());
    try {
      expect(reader.context.length).toBe(0);
      expect(reader.context.pending.map(({ id }) => id)).toEqual([input.id]);
      expect(stopOf(reader.context)).toBeUndefined();
      expect(reader.loop.shouldSend()).toBe(true);
    } finally {
      await reader.close();
    }
  });

  it("keeps the in-flight marker across a dropped draft so recovery still returns the input", async () => {
    const dbPath = join(tempDir, "restart-reset-crash.db");
    const gate = new mock.MockGate();
    const provider = newMock();
    provider.enqueue(async (ctx) => {
      ctx.toolCall("echo", { value: "unfinished" });
      await ctx.flush();
      await gate.wait(ctx.signal);
      return "";
    });
    const input = llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "hi" })] });
    const writer = await openRuntime(dbPath, provider);
    try {
      writer.context.pending.push(input);
      void writer.loop.run().catch(() => {});
      await gate.arrived;
      await expect
        .poll(() => writer.context.pending.some((message) => agentLoop.isInFlightDraft(message)))
        .toBe(true);
      await writer.sqliteService.flush();
      await writer.sqliteService.close();
    } finally {
      gate.release();
      writer.scope.dispose();
    }

    // Drop the draft as settle() would, then crash before uncommitting the input.
    const middle = openContext(dbPath);
    try {
      const opened = await middle.open();
      expect(opened.context.length).toBe(1);
      const draftIndex = opened.context.pending.findIndex((message) =>
        agentLoop.isInFlightDraft(message),
      );
      expect(draftIndex).toBeGreaterThanOrEqual(0);
      opened.context.pending.splice(draftIndex, 1);
      await opened.sqliteService.flush();
      await opened.sqliteService.close();
    } finally {
      middle.scope.dispose();
    }

    const reader = await openRuntime(dbPath, newMock());
    try {
      expect(reader.context.length).toBe(0);
      expect(reader.context.pending.map(({ id }) => id)).toEqual([input.id]);
      expect(reader.loop.shouldSend()).toBe(true);
    } finally {
      await reader.close();
    }
  });

  it.each(["resolved", "rejected", "retired"] as const)(
    "keeps the input queued when the context transform is %s before it commits",
    async (disposition) => {
      const dbPath = join(tempDir, `abort-${disposition}.db`);
      const provider = newMock();
      const writer = await openRuntime(dbPath, provider);
      const input = llm.UserMessage.create({
        content: [llm.TextBlock.create({ text: "Keep this input" })],
      });
      const assertContext = (value: InstanceType<ContextModule["Context"]>) => {
        expect(value.length).toBe(0);
        const users = value.pending.filter((message) => message instanceof llm.UserMessage);
        expect(users.map((message) => message.id)).toEqual([input.id]);
        if (disposition === "retired") {
          expect(stopOf(value)).toBeUndefined();
        } else {
          expect(stopOf(value)).toBeInstanceOf(llm.AbortedErrorInfo);
        }
      };
      try {
        const entered = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        writer.scope.setup(() => {
          writer.loop.hooks.prepareMessages.use(async (messages, next) => {
            entered.resolve();
            await release.promise;
            if (disposition === "rejected") throw new Error("Transform cancelled");
            return next(messages);
          });
        });
        writer.context.pending.push(input);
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

  it("persists the stop record with its variant chain across a context reload", async () => {
    const dbPath = join(tempDir, "run-stop.db");
    const provider = newMock();
    provider.enqueue({ error: { message: "persisted failure" } });
    const first = await openRuntime(dbPath, provider);
    const input = llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "hi" })] });
    first.context.pending.push(input);
    await first.loop.run();
    expect(first.context.length).toBe(0);
    expect(stopOf(first.context)).toBeInstanceOf(llm.UnknownErrorInfo);
    await first.close();

    const second = await openRuntime(dbPath, newMock());
    try {
      const restored = stopOf(second.context);
      expect(restored).toBeInstanceOf(llm.UnknownErrorInfo);
      expect(restored?.message).toContain("persisted failure");
      expect(second.context.length).toBe(0);
      expect(second.context.pending.map(({ id }) => id)).toEqual([input.id]);
      expect(second.loop.shouldSend()).toBe(false);
    } finally {
      await second.close();
    }
  });
});
