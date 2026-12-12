import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

function createTempDir(prefix: string): string {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  return mkdtempSync(join(artifacts, prefix));
}

describe("goal context fork e2e", () => {
  it("restores DshGoalService state at the exact fork cursor across batch boundaries and mid-batch splits", async () => {
    const directory = createTempDir("dsh-goal-fork-");
    const dbPath = join(directory, "dsh-goal-fork.db");
    const modules = await createHarnessModules();
    try {
      const [contextMod, di, dshGoalMod, llm, sqlite, trees] = await Promise.all([
        modules.load<typeof import("../../packages/context/src/index.ts")>(
          "/packages/context/src/index.ts",
        ),
        modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
        modules.load<typeof import("../../packages/dsh-goal/src/index.ts")>(
          "/packages/dsh-goal/src/index.ts",
        ),
        modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
        modules.load<typeof import("../../packages/sqlite/src/index.ts")>(
          "/packages/sqlite/src/index.ts",
        ),
        modules.load<typeof import("../../packages/linked-tree/src/index.ts")>(
          "/packages/linked-tree/src/index.ts",
        ),
      ]);

      const root = di.Scope.createRoot();
      root.provideAll([
        di.createDescriptor(sqlite.SqliteService, { path: dbPath }),
        trees.LinkedTree,
      ]);
      await root.ready();

      try {
        const srcScope = root.createChild({ id: "session:src" });
        srcScope.provideAll([contextMod.Context, dshGoalMod.DshGoalService]);
        srcScope.setup(() => {
          const ctx = di.inject(contextMod.Context);
          const goal = di.inject(dshGoalMod.DshGoalService);
          ctx.hooks.batch.use((messages, next) => {
            const batch = next(messages);
            goal.recordBatchMeta(batch);
            return batch;
          });
        });
        await srcScope.ready();

        const srcContext = srcScope.get(contextMod.Context);
        const srcGoal = srcScope.get(dshGoalMod.DshGoalService);

        srcContext.pending.messages.push(
          llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "hello" })] }),
        );
        srcContext.batch();

        const created = srcGoal.create("Ship feature", 5);
        srcContext.pending.messages.push(
          llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "start goal" })] }),
        );
        srcContext.batch();

        const round1 = srcGoal.startNextRound();
        expect(round1?.round).toBe(1);
        srcContext.pending.messages.push(
          llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "round 1" })] }),
        );
        srcContext.batch();

        // Uncommitted pending: complete (testing pending.meta before batch())
        srcGoal.update({
          goalId: created.goal.id,
          revision: round1!.goal.revision,
          action: "complete",
        });
        srcContext.pending.messages.push(
          llm.AssistantMessage.create({
            provider: "mock",
            model: "mock",
            content: [llm.TextBlock.create({ text: "done" })],
          }),
        );

        await srcContext.clone({ batchIndex: 0 }, "session:fork-before");
        const forkBefore = root.createChild({ id: "session:fork-before" });
        forkBefore.provideAll([contextMod.Context, dshGoalMod.DshGoalService]);
        await forkBefore.ready();
        expect(forkBefore.get(dshGoalMod.DshGoalService).state.value).toBeNull();
        forkBefore.dispose();

        await srcContext.clone({ batchIndex: 1 }, "session:fork-created");
        const forkCreated = root.createChild({ id: "session:fork-created" });
        forkCreated.provideAll([contextMod.Context, dshGoalMod.DshGoalService]);
        await forkCreated.ready();
        const createdSnap = forkCreated.get(dshGoalMod.DshGoalService).state.value;
        expect(createdSnap?.goal.objective).toBe("Ship feature");
        expect(createdSnap?.goal.phase).toBe("active");
        expect(createdSnap?.goal.roundsStarted).toBe(0);
        forkCreated.dispose();

        await srcContext.clone({ batchIndex: 2 }, "session:fork-round1");
        const forkRound1 = root.createChild({ id: "session:fork-round1" });
        forkRound1.provideAll([contextMod.Context, dshGoalMod.DshGoalService]);
        await forkRound1.ready();
        const round1Snap = forkRound1.get(dshGoalMod.DshGoalService).state.value;
        expect(round1Snap?.goal.phase).toBe("active");
        expect(round1Snap?.goal.roundsStarted).toBe(1);
        forkRound1.dispose();

        await srcContext.clone(undefined, "session:fork-complete");
        const forkComplete = root.createChild({ id: "session:fork-complete" });
        forkComplete.provideAll([contextMod.Context, dshGoalMod.DshGoalService]);
        await forkComplete.ready();
        expect(forkComplete.get(dshGoalMod.DshGoalService).state.value?.goal.phase).toBe("complete");
        forkComplete.dispose();
      } finally {
        const db = root.get(sqlite.SqliteService);
        root.dispose();
        await db.close();
      }
    } finally {
      await modules.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("restores KimiGoalService state at the fork cursor and recovers active goals as paused", async () => {
    const directory = createTempDir("kimi-goal-fork-");
    const dbPath = join(directory, "kimi-goal-fork.db");
    const modules = await createHarnessModules();
    try {
      const [contextMod, di, kimiGoalMod, llm, sqlite, trees] = await Promise.all([
        modules.load<typeof import("../../packages/context/src/index.ts")>(
          "/packages/context/src/index.ts",
        ),
        modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
        modules.load<typeof import("../../packages/kimi-goal/src/index.ts")>(
          "/packages/kimi-goal/src/index.ts",
        ),
        modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
        modules.load<typeof import("../../packages/sqlite/src/index.ts")>(
          "/packages/sqlite/src/index.ts",
        ),
        modules.load<typeof import("../../packages/linked-tree/src/index.ts")>(
          "/packages/linked-tree/src/index.ts",
        ),
      ]);

      const root = di.Scope.createRoot();
      root.provideAll([
        di.createDescriptor(sqlite.SqliteService, { path: dbPath }),
        trees.LinkedTree,
      ]);
      await root.ready();

      try {
        const srcScope = root.createChild({ id: "session:src" });
        srcScope.provideAll([contextMod.Context, kimiGoalMod.KimiGoalService]);
        srcScope.setup(() => {
          const ctx = di.inject(contextMod.Context);
          const goal = di.inject(kimiGoalMod.KimiGoalService);
          ctx.hooks.batch.use((messages, next) => {
            const batch = next(messages);
            goal.recordBatchMeta(batch);
            return batch;
          });
        });
        await srcScope.ready();

        const srcContext = srcScope.get(contextMod.Context);
        const srcGoal = srcScope.get(kimiGoalMod.KimiGoalService);

        srcContext.pending.messages.push(
          llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "hi" })] }),
        );
        srcContext.batch();

        srcGoal.createGoal({ objective: "Verify fork recovery" });
        srcContext.pending.messages.push(
          llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "go" })] }),
        );
        srcContext.batch();

        srcGoal.markComplete("All checks passed");
        srcContext.pending.messages.push(
          llm.AssistantMessage.create({
            provider: "mock",
            model: "mock",
            content: [llm.TextBlock.create({ text: "finished" })],
          }),
        );
        srcContext.batch();

        await srcContext.clone({ batchIndex: 0 }, "session:fork-empty");
        const forkEmpty = root.createChild({ id: "session:fork-empty" });
        forkEmpty.provideAll([contextMod.Context, kimiGoalMod.KimiGoalService]);
        await forkEmpty.ready();
        expect(forkEmpty.get(kimiGoalMod.KimiGoalService).goal).toBeNull();
        forkEmpty.dispose();

        await srcContext.clone({ batchIndex: 1 }, "session:fork-active");
        const forkActive = root.createChild({ id: "session:fork-active" });
        forkActive.provideAll([contextMod.Context, kimiGoalMod.KimiGoalService]);
        await forkActive.ready();
        const activeSnap = forkActive.get(kimiGoalMod.KimiGoalService).goal;
        expect(activeSnap?.objective).toBe("Verify fork recovery");
        expect(activeSnap?.status).toBe("paused");
        expect(activeSnap?.terminalReason).toBe("Paused after session reload");
        forkActive.dispose();

        await srcContext.clone({ batchIndex: 2 }, "session:fork-complete");
        const forkComplete = root.createChild({ id: "session:fork-complete" });
        forkComplete.provideAll([contextMod.Context, kimiGoalMod.KimiGoalService]);
        await forkComplete.ready();
        const completeSnap = forkComplete.get(kimiGoalMod.KimiGoalService).goal;
        expect(completeSnap?.status).toBe("complete");
        expect(completeSnap?.terminalReason).toBe("All checks passed");
        forkComplete.dispose();
      } finally {
        const db = root.get(sqlite.SqliteService);
        root.dispose();
        await db.close();
      }
    } finally {
      await modules.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
