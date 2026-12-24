import { brand } from "@harness/brand";
import type { ModelId, ModelProviderId } from "@harness/model";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import type { ToolCallId } from "../../packages/llm/src/index.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";

function createTempDir(prefix: string): string {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  return mkdtempSync(join(artifacts, prefix));
}

it("keeps the committed reply after an abrupt mid-tool-call crash", async () => {
  const directory = createTempDir("context-mid-turn-crash-");
  const dbPath = join(directory, "context.db");
  const modules = await createHarnessModules();
  try {
    const [agent, contextMod, di, llm, mock, models, selection, sqlite, tools, toolSetups, trees] =
      await Promise.all([
        modules.load<typeof import("../../packages/agent-loop/src/index.ts")>(
          "/packages/agent-loop/src/index.ts",
        ),
        modules.load<typeof import("../../packages/context/src/index.ts")>(
          "/packages/context/src/index.ts",
        ),
        modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
        modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
        modules.load<typeof import("../../packages/mock-llm/src/index.ts")>(
          "/packages/mock-llm/src/index.ts",
        ),
        modules.load<typeof import("../../packages/model-provider/src/index.ts")>(
          "/packages/model-provider/src/index.ts",
        ),
        modules.load<typeof import("../../packages/model-selection/src/index.ts")>(
          "/packages/model-selection/src/index.ts",
        ),
        modules.load<typeof import("../../packages/sqlite/src/index.ts")>(
          "/packages/sqlite/src/index.ts",
        ),
        modules.load<typeof import("../../packages/tool-call/src/index.ts")>(
          "/packages/tool-call/src/index.ts",
        ),
        modules.load<typeof import("../../packages/tool-call/src/setups.ts")>(
          "/packages/tool-call/src/setups.ts",
        ),
        modules.load<typeof import("../../packages/linked-tree/src/index.ts")>(
          "/packages/linked-tree/src/index.ts",
        ),
      ]);

    const open = async () => {
      const scope = di.Scope.createRoot();
      scope.provideAll([
        di.createDescriptor(sqlite.SqliteService, { path: dbPath }),
        trees.LinkedTree,
      ]);
      await scope.ready();
      return scope;
    };

    const toolGate = new mock.MockGate();
    const sessionId = "conv-mid-tool";
    const userMsg = llm.UserMessage.create({
      content: [llm.TextBlock.create({ text: "Run the check" })],
    });

    const first = await open();
    try {
      const modelProvider = await modules.load<
        typeof import("../../packages/model-provider/src/index.ts")
      >("/packages/model-provider/src/index.ts");
      first.provideAll([
        models.ModelProviderManager,
        selection.ModelSelectionService,
      ]);
      first.get(selection.ModelSelectionService).select(brand<ModelId>("mock"));
      const providerScope = first
        .get(models.ModelProviderManager)
        .createProviderScope(brand<ModelProviderId>("mock"));
      providerScope.provide(
        modelProvider.ModelProvider,
        di.createDescriptor(mock.ScriptedMockLlmProvider, {
          providerId: brand<ModelProviderId>("mock"),
          models: [{ id: "mock", name: "Mock", provider: "mock" }],
        }),
      );
      const scripted = providerScope.get(modelProvider.ModelProvider) as InstanceType<
        typeof mock.ScriptedMockLlmProvider
      >;
      scripted.enqueue({
        toolCalls: [{ id: "call-1", name: "slow_tool", arguments: { target: "db" } }],
      });

      const child = first.createChild({ id: sessionId });
      child.provideAll([
        contextMod.Context,
        tools.ToolCallService,
        agent.AgentLoop,
      ]);
      child.setup(() => {
        toolSetups.useToolCallDeclarationsHook();
        toolSetups.useToolCallBatchDedupHook();
        toolSetups.useToolCallExecuteHook();
        child.get(tools.ToolCallService).useTool(
          tools.functionTool({
            name: "slow_tool",
            description: "Blocks until released",
            parameters: z.object({ target: z.string() }),
            execute: async () => {
              await toolGate.wait();
              return [llm.TextBlock.create({ text: "done" })];
            },
          }),
        );
      });

      await child.ready();
      const activeContext = child.get(contextMod.Context);
      activeContext.pending.push(userMsg);
      const runPromise = child.get(agent.AgentLoop).run();

      await Promise.race([toolGate.arrived, runPromise]);
      expect(toolGate.isWaiting).toBe(true);

      // Flush pending state to SQLite while the tool call is still in-flight, then crash.
      await first.get(sqlite.SqliteService).flush();
    } finally {
      await first.get(sqlite.SqliteService).close();
      toolGate.release();
      first.dispose();
    }

    // Recover in a fresh process/scope.
    let expectedLength = 0;
    const second = await open();
    try {
      const child = second.createChild({ id: sessionId });
      child.provideAll([
        contextMod.Context,
        models.ModelProviderManager,
        selection.ModelSelectionService,
        agent.AgentLoop,
      ]);
      await child.ready();
      const recovered = child.get(contextMod.Context);

      expect(recovered.head).toBeInstanceOf(llm.AssistantMessage);
      expect(recovered.pending.some((message) => message instanceof llm.AssistantMessage)).toBe(false);
      expectedLength = recovered.length + recovered.pending.length + 1;

      // Complete the interrupted tool turn after recovery and verify it commits cleanly.
      recovered.pending.push(
        llm.ToolResultMessage.create({
          toolCallId: brand<ToolCallId>("call-1"),
          toolName: "slow_tool",
          content: [llm.TextBlock.create({ text: "recovered-result" })],
        }),
      );
      recovered.commit();
      await second.get(sqlite.SqliteService).flush();
    } finally {
      await second.get(sqlite.SqliteService).close();
      second.dispose();
    }

    // Third restart verifies both the pre-crash UserMessage and post-recovery tool turn.
    const third = await open();
    try {
      const child = third.createChild({ id: sessionId });
      child.provide(contextMod.Context);
      await child.ready();
      const verified = child.get(contextMod.Context);

      expect(verified.length).toBe(expectedLength);
      expect(verified.pending).toHaveLength(0);
      const entries = (await Array.fromAsync(verified.readBackward()))
        .reverse()
        .map(({ message }) => message);
      expect(entries[0]!.id).toBe(userMsg.id);
      expect(entries.at(-2)).toBeInstanceOf(llm.AssistantMessage);
      expect(entries.at(-1)).toBeInstanceOf(llm.ToolResultMessage);
    } finally {
      await third.get(sqlite.SqliteService).close();
      third.dispose();
    }
  } finally {
    await modules.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("preserves mid-batch forks and copy-on-write BatchMeta updates across restarts", async () => {
  const directory = createTempDir("context-fork-cow-");
  const dbPath = join(directory, "context.db");
  const modules = await createHarnessModules();
  try {
    const [contextMod, di, llm, sqlite, trees] = await Promise.all([
      modules.load<typeof import("../../packages/context/src/index.ts")>(
        "/packages/context/src/index.ts",
      ),
      modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
      modules.load<typeof import("../../packages/sqlite/src/index.ts")>(
        "/packages/sqlite/src/index.ts",
      ),
      modules.load<typeof import("../../packages/linked-tree/src/index.ts")>(
        "/packages/linked-tree/src/index.ts",
      ),
    ]);

    const open = async () => {
      const scope = di.Scope.createRoot();
      scope.provideAll([
        di.createDescriptor(sqlite.SqliteService, { path: dbPath }),
        trees.LinkedTree,
      ]);
      await scope.ready();
      return scope;
    };

    const tagField = contextMod.ContextState.defineField("test:persistence:tag", z.string());
    const m1 = llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "msg-1" })] });
    const m2 = llm.AssistantMessage.create({ content: [llm.TextBlock.create({ text: "msg-2" })] });
    const m3 = llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "msg-3" })] });

    const first = await open();
    let forkId: string;
    try {
      const rootCtx = first.createChild({ id: "main-branch" });
      rootCtx.provide(contextMod.Context);
      await rootCtx.ready();
      const ctx = rootCtx.get(contextMod.Context);

      ctx.pending.push(m1, m2);
      ctx.commit();
      ctx.pending.push(m3);
      ctx.commit();

      // Fork mid-batch at message 1 (only m1).
      forkId = await ctx.clone(1, undefined, m2.id);

      // Mutate state on the original branch after fork.
      ctx.state.set(tagField, "edited-after-fork");
      await first.get(sqlite.SqliteService).flush();
    } finally {
      await first.get(sqlite.SqliteService).close();
      first.dispose();
    }

    const second = await open();
    try {
      const mainScope = second.createChild({ id: "main-branch" });
      mainScope.provide(contextMod.Context);
      await mainScope.ready();
      const mainCtx = mainScope.get(contextMod.Context);

      const mainEntries = await Array.fromAsync(mainCtx.readBackward());
      expect(mainEntries.map(({ message }) => message.id)).toEqual([m3.id, m2.id, m1.id]);
      expect(mainCtx.state.get(tagField)).toBe("edited-after-fork");

      const forkScope = second.createChild({ id: forkId });
      forkScope.provide(contextMod.Context);
      await forkScope.ready();
      const forkCtx = forkScope.get(contextMod.Context);

      const forkEntries = await Array.fromAsync(forkCtx.readBackward());
      expect(forkEntries.map(({ message }) => message.id)).toEqual([m1.id]);
      expect(forkCtx.state.get(tagField)).toBeUndefined();
    } finally {
      await second.get(sqlite.SqliteService).close();
      second.dispose();
    }
  } finally {
    await modules.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
