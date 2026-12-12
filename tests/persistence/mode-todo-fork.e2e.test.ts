import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { brand } from "@harness/brand";
import { describe, expect, it } from "vite-plus/test";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";

function createTempDir(prefix: string): string {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  return mkdtempSync(join(artifacts, prefix));
}

describe("mode and todo context fork e2e", () => {
  it("persists and forks DshTodoService and KimiTodoService via Context BatchMeta", async () => {
    const directory = createTempDir("todo-fork-");
    const dbPath = join(directory, "todo-fork.db");
    const modules = await createHarnessModules();
    try {
      const [contextMod, di, dshTodoMod, kimiTodoMod, kimiTodoSetups, llm, sqlite, trees] =
        await Promise.all([
          modules.load<typeof import("../../packages/context/src/index.ts")>(
            "/packages/context/src/index.ts",
          ),
          modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
          modules.load<typeof import("../../packages/dsh-todo/src/index.ts")>(
            "/packages/dsh-todo/src/index.ts",
          ),
          modules.load<typeof import("../../packages/kimi-todo/src/index.ts")>(
            "/packages/kimi-todo/src/index.ts",
          ),
          modules.load<typeof import("../../packages/kimi-todo/src/setups.ts")>(
            "/packages/kimi-todo/src/setups.ts",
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
        srcScope.provideAll([
          contextMod.Context,
          dshTodoMod.DshTodoService,
          kimiTodoMod.KimiTodoService,
        ]);
        srcScope.setup(() => {
          const ctx = di.inject(contextMod.Context);
          const dshTodo = di.inject(dshTodoMod.DshTodoService);
          ctx.hooks.batch.use((messages, next) => {
            const batch = next(messages);
            batch.meta.set(dshTodoMod.DshTodoStateField, [...dshTodo.todos.value]);
            return batch;
          });
          kimiTodoSetups.useKimiTodoContextHook();
        });

        await srcScope.ready();

        const srcContext = srcScope.get(contextMod.Context);
        const srcDshTodo = srcScope.get(dshTodoMod.DshTodoService);
        const srcKimiTodo = srcScope.get(kimiTodoMod.KimiTodoService);

        // Batch 0: first todo list
        srcDshTodo.set([{ content: "step 1", status: "in_progress" }]);
        srcKimiTodo.todos.push({ title: "kimi 1", status: "in_progress" });
        srcContext.pending.messages.push(
          llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "b0" })] }),
        );
        srcContext.batch();

        // Batch 1: updated todo list
        srcDshTodo.set([
          { content: "step 1", status: "completed" },
          { content: "step 2", status: "pending" },
        ]);
        srcKimiTodo.todos.splice(
          0,
          srcKimiTodo.todos.length,
          { title: "kimi 1", status: "done" },
          { title: "kimi 2", status: "pending" },
        );
        srcContext.pending.messages.push(
          llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "b1" })] }),
        );
        srcContext.batch();

        // Uncommitted pending: cleared
        srcDshTodo.todos.value = [];
        srcKimiTodo.todos.splice(0);

        const openFork = async (id: string) => {
          const scope = root.createChild({ id });
          scope.provideAll([
            contextMod.Context,
            dshTodoMod.DshTodoService,
            kimiTodoMod.KimiTodoService,
          ]);
          await scope.ready();
          return scope;
        };

        await srcContext.clone({ batchIndex: 0 }, "session:fork-b0");
        const forkB0 = await openFork("session:fork-b0");
        expect(forkB0.get(dshTodoMod.DshTodoService).todos.value).toEqual([
          { content: "step 1", status: "in_progress" },
        ]);
        expect(forkB0.get(kimiTodoMod.KimiTodoService).todos).toEqual([
          { title: "kimi 1", status: "in_progress" },
        ]);
        forkB0.dispose();

        await srcContext.clone({ batchIndex: 1 }, "session:fork-b1");
        const forkB1 = await openFork("session:fork-b1");
        expect(forkB1.get(dshTodoMod.DshTodoService).todos.value).toHaveLength(2);
        expect(forkB1.get(kimiTodoMod.KimiTodoService).todos).toHaveLength(2);
        forkB1.dispose();

        await srcContext.clone(undefined, "session:fork-cleared");
        const forkCleared = await openFork("session:fork-cleared");
        expect(forkCleared.get(dshTodoMod.DshTodoService).todos.value).toEqual([]);
        expect(forkCleared.get(kimiTodoMod.KimiTodoService).todos).toEqual([]);
        forkCleared.dispose();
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

  it("persists and forks DshTeamService and KimiTowerService via Context BatchMeta", async () => {
    const directory = createTempDir("team-tower-fork-");
    const dbPath = join(directory, "team-tower-fork.db");
    const modules = await createHarnessModules();
    try {
      const [
        contextMod,
        di,
        dshTeamMod,
        dshTeamSetups,
        llm,
        managerMod,
        slashMod,
        sqlite,
        subagentCoreMod,
        subagentSetups,
        kimiSubagentMod,
        kimiSwarmMod,
        kimiTowerMod,
        trees,
      ] = await Promise.all([
        modules.load<typeof import("../../packages/context/src/index.ts")>(
          "/packages/context/src/index.ts",
        ),
        modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
        modules.load<typeof import("../../packages/dsh-team/src/index.ts")>(
          "/packages/dsh-team/src/index.ts",
        ),
        modules.load<typeof import("../../packages/dsh-team/src/setups.ts")>(
          "/packages/dsh-team/src/setups.ts",
        ),
        modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
        modules.load<typeof import("../../packages/session-manager/src/index.ts")>(
          "/packages/session-manager/src/index.ts",
        ),
        modules.load<typeof import("../../packages/slash-commands/src/index.ts")>(
          "/packages/slash-commands/src/index.ts",
        ),
        modules.load<typeof import("../../packages/sqlite/src/index.ts")>(
          "/packages/sqlite/src/index.ts",
        ),
        modules.load<typeof import("../../packages/subagent/src/index.ts")>(
          "/packages/subagent/src/index.ts",
        ),
        modules.load<typeof import("../../packages/subagent/src/setups.ts")>(
          "/packages/subagent/src/setups.ts",
        ),
        modules.load<typeof import("../../packages/kimi-subagent/src/index.ts")>(
          "/packages/kimi-subagent/src/index.ts",
        ),
        modules.load<typeof import("../../packages/kimi-swarm/src/index.ts")>(
          "/packages/kimi-swarm/src/index.ts",
        ),
        modules.load<typeof import("../../packages/kimi-tower/src/index.ts")>(
          "/packages/kimi-tower/src/index.ts",
        ),
        modules.load<typeof import("../../packages/linked-tree/src/index.ts")>(
          "/packages/linked-tree/src/index.ts",
        ),
      ]);

      const root = di.Scope.createRoot();
      root.provideAll([
        di.createDescriptor(sqlite.SqliteService, { path: dbPath }),
        trees.LinkedTree,
        managerMod.SessionManager,
        slashMod.SlashCommandRegistry,
      ]);
      root.setup(() => {
        subagentSetups.useSubagentSetupHook();
      });
      await root.ready();

      try {
        const manager = root.get(managerMod.SessionManager);
        const srcId = brand<SessionId>("src");
        await manager.create({ id: srcId });
        const srcScope = manager.sessions.get(srcId)!.scope;
        srcScope.provideAll([
          contextMod.Context,
          dshTeamMod.DshTeamService,
          subagentCoreMod.SubagentService,
          kimiSubagentMod.KimiSubagentService,
          kimiSwarmMod.KimiSwarmService,
          kimiTowerMod.KimiTowerService,
        ]);
        srcScope.setup(() => {
          dshTeamSetups.useDshTeamContextHook();
          const ctx = di.inject(contextMod.Context);
          const tower = di.inject(kimiTowerMod.KimiTowerService);
          ctx.hooks.batch.use((messages, next) => {
            const batch = next(messages);
            batch.meta.set(kimiTowerMod.KimiTowerModeField, { active: tower.isActive.value });
            return batch;
          });
        });
        await srcScope.ready();

        const srcContext = srcScope.get(contextMod.Context);
        const srcTeam = srcScope.get(dshTeamMod.DshTeamService);
        const srcTower = srcScope.get(kimiTowerMod.KimiTowerService);

        // Batch 0: team enabled + 1 task, tower inactive
        srcTeam.setEnabled(true);
        srcTeam.createTask({ subject: "t1", description: "first task" });
        srcContext.pending.messages.push(
          llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "b0" })] }),
        );
        srcContext.batch();

        // Batch 1: task completed, tower entered
        srcTeam.updateTask({
          taskId: "1",
          expectedRevision: 1,
          action: "complete",
          actor: "root",
          isRoot: true,
        });
        await srcTower.enter();
        srcContext.pending.messages.push(
          llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "b1" })] }),
        );
        srcContext.batch();

        // Uncommitted pending: team disabled, tower exited
        srcTeam.setEnabled(false);
        srcTower.exit();

        const openFork = async (id: string) => {
          const forkId = brand<SessionId>(id);
          await manager.create({ id: forkId });
          const scope = manager.sessions.get(forkId)!.scope;
          scope.provideAll([
            contextMod.Context,
            dshTeamMod.DshTeamService,
            subagentCoreMod.SubagentService,
            kimiSubagentMod.KimiSubagentService,
            kimiSwarmMod.KimiSwarmService,
            kimiTowerMod.KimiTowerService,
          ]);
          await scope.ready();
          return scope;
        };

        await srcContext.clone({ batchIndex: 0 }, "session:fork-b0");
        const forkB0 = await openFork("fork-b0");
        expect(forkB0.get(dshTeamMod.DshTeamService).isEnabled).toBe(true);
        expect(forkB0.get(dshTeamMod.DshTeamService).getTask("1").status).toBe("pending");
        expect(forkB0.get(kimiTowerMod.KimiTowerService).isActive.value).toBe(false);
        forkB0.dispose();

        await srcContext.clone({ batchIndex: 1 }, "session:fork-b1");
        const forkB1 = await openFork("fork-b1");
        expect(forkB1.get(dshTeamMod.DshTeamService).isEnabled).toBe(true);
        expect(forkB1.get(dshTeamMod.DshTeamService).getTask("1").status).toBe("completed");
        expect(forkB1.get(kimiTowerMod.KimiTowerService).isActive.value).toBe(true);
        forkB1.dispose();

        await srcContext.clone(undefined, "session:fork-pending");
        const forkPending = await openFork("fork-pending");
        expect(forkPending.get(dshTeamMod.DshTeamService).isEnabled).toBe(false);
        expect(forkPending.get(kimiTowerMod.KimiTowerService).isActive.value).toBe(false);
        forkPending.dispose();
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
