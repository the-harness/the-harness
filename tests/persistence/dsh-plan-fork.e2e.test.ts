import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

function createTempDir(prefix: string): string {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  return mkdtempSync(join(artifacts, prefix));
}

describe("dsh plan context fork e2e", () => {
  it("persists and restores DshPlanService active/entered across reload and fork cursors", async () => {
    const directory = createTempDir("dsh-plan-fork-");
    const dbPath = join(directory, "dsh-plan-fork.db");
    const modules = await createHarnessModules();
    try {
      const [contextMod, di, dshPlanMod, llm, sqlite, trees] = await Promise.all([
        modules.load<typeof import("../../packages/context/src/index.ts")>(
          "/packages/context/src/index.ts",
        ),
        modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
        modules.load<typeof import("../../packages/dsh-plan/src/index.ts")>(
          "/packages/dsh-plan/src/index.ts",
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
        srcScope.provideAll([contextMod.Context, dshPlanMod.DshPlanService]);
        srcScope.setup(() => {
          const ctx = di.inject(contextMod.Context);
          const plan = di.inject(dshPlanMod.DshPlanService);
          ctx.hooks.batch.use((messages, next) => {
            const batch = next(messages);
            plan.recordBatchMeta(batch);
            return batch;
          });
        });
        await srcScope.ready();

        const srcContext = srcScope.get(contextMod.Context);
        const srcPlan = srcScope.get(dshPlanMod.DshPlanService);

        // Batch 0: before entering plan mode
        srcContext.pending.messages.push(
          llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "hello" })] }),
        );
        srcContext.batch();

        // Batch 1: enter plan mode
        srcPlan.setActive(true, { notify: true });
        srcContext.batch();

        // Uncommitted pending: exit plan mode (entered stays true, active becomes false)
        srcPlan.setActive(false, { notify: true });

        // Fork at Batch 0 -> active: false, entered: false
        await srcContext.clone({ batchIndex: 0 }, "session:fork-before");
        const forkBefore = root.createChild({ id: "session:fork-before" });
        forkBefore.provideAll([contextMod.Context, dshPlanMod.DshPlanService]);
        await forkBefore.ready();
        expect(forkBefore.get(dshPlanMod.DshPlanService).active.value).toBe(false);
        expect(forkBefore.get(dshPlanMod.DshPlanService).entered.value).toBe(false);
        forkBefore.dispose();

        // Fork at Batch 1 -> active: true, entered: true
        await srcContext.clone({ batchIndex: 1 }, "session:fork-active");
        const forkActive = root.createChild({ id: "session:fork-active" });
        forkActive.provideAll([contextMod.Context, dshPlanMod.DshPlanService]);
        await forkActive.ready();
        expect(forkActive.get(dshPlanMod.DshPlanService).active.value).toBe(true);
        expect(forkActive.get(dshPlanMod.DshPlanService).entered.value).toBe(true);
        forkActive.dispose();

        // Fork full context (including uncommitted pending.meta) -> active: false, entered: true
        await srcContext.clone(undefined, "session:fork-exited");
        const forkExited = root.createChild({ id: "session:fork-exited" });
        forkExited.provideAll([contextMod.Context, dshPlanMod.DshPlanService]);
        await forkExited.ready();
        expect(forkExited.get(dshPlanMod.DshPlanService).active.value).toBe(false);
        expect(forkExited.get(dshPlanMod.DshPlanService).entered.value).toBe(true);
        forkExited.dispose();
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
