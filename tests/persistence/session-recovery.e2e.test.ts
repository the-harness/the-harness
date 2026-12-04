import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

function createTempDir(prefix: string): string {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  return mkdtempSync(join(artifacts, prefix));
}

it("discards uncommitted drafts and preserves archived/unarchived subtrees across restarts", async () => {
  const directory = createTempDir("session-catalog-archive-");
  const dbPath = join(directory, "sessions.db");
  const modules = await createHarnessModules();
  try {
    const [archiveMod, catalogMod, di, sqlite] = await Promise.all([
      modules.load<typeof import("../../packages/session-archive/src/index.ts")>(
        "/packages/session-archive/src/index.ts",
      ),
      modules.load<typeof import("../../packages/session-catalog/src/index.ts")>(
        "/packages/session-catalog/src/index.ts",
      ),
      modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      modules.load<typeof import("../../packages/sqlite/src/index.ts")>(
        "/packages/sqlite/src/index.ts",
      ),
    ]);

    const open = () => {
      const scope = di.createRootScope();
      scope.provideAll([
        di.createDescriptor(sqlite.SqliteService, { path: dbPath }),
        catalogMod.SessionCatalog,
        archiveMod.SessionArchiveService,
      ]);
      return scope;
    };

    const first = open();
    try {
      const catalog = first.get(catalogMod.SessionCatalog);
      const archive = first.get(archiveMod.SessionArchiveService);

      // Draft session mutated in memory must not survive restart.
      catalog.create({ id: "draft-1", workspaceId: "ws-1", draft: true });
      catalog.rename("draft-1", "Never persisted");
      catalog.pin("draft-1");

      // Committed parent + child subtree, plus another committed session that gets archived.
      catalog.create({ id: "parent-1", workspaceId: "ws-1" });
      catalog.rename("parent-1", "Main Session");
      catalog.pin("parent-1");
      catalog.create({ id: "child-1", workspaceId: "ws-1", parentId: "parent-1" });

      catalog.create({ id: "arch-parent", workspaceId: "ws-1" });
      catalog.pin("arch-parent");
      catalog.create({ id: "arch-child", workspaceId: "ws-1", parentId: "arch-parent" });
      archive.archive("arch-parent");

      await first.get(sqlite.SqliteService).flush();
    } finally {
      const db = first.get(sqlite.SqliteService);
      first.dispose();
      await db.close();
    }

    const second = open();
    try {
      const catalog = second.get(catalogMod.SessionCatalog);
      const archive = second.get(archiveMod.SessionArchiveService);

      expect(catalog.get("draft-1")).toBeUndefined();
      expect(catalog.get("parent-1")?.title).toBe("Main Session");
      expect(catalog.get("parent-1")?.pinnedAt).toBeTypeOf("number");
      expect(catalog.get("child-1")?.parentId).toBe("parent-1");

      expect(catalog.get("arch-parent")).toBeUndefined();
      expect(catalog.get("arch-child")).toBeUndefined();
      expect(archive.items.map((item) => item.summary.id).sort()).toEqual([
        "arch-child",
        "arch-parent",
      ]);

      // Unarchive mid-lifecycle and restart again.
      archive.unarchive("arch-parent");
      await second.get(sqlite.SqliteService).flush();
    } finally {
      await second.get(sqlite.SqliteService).close();
      second.dispose();
    }

    const third = open();
    try {
      const catalog = third.get(catalogMod.SessionCatalog);
      const archive = third.get(archiveMod.SessionArchiveService);

      expect(archive.items).toHaveLength(0);
      expect(catalog.get("arch-parent")?.pinnedAt).toBeUndefined();
      expect(catalog.get("arch-child")?.parentId).toBe("arch-parent");
    } finally {
      await third.get(sqlite.SqliteService).close();
      third.dispose();
    }
  } finally {
    await modules.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("recovers running statuses as interrupted and restores pending user interactions across restarts", async () => {
  const directory = createTempDir("session-status-interaction-");
  const dbPath = join(directory, "status.db");
  const modules = await createHarnessModules();
  try {
    const [di, digestMod, interactionMod, sqlite, statusMod, statusNode] =
      await Promise.all([
        modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
        modules.load<typeof import("../../packages/session-digest/src/index.ts")>(
          "/packages/session-digest/src/index.ts",
        ),
        modules.load<typeof import("../../packages/user-interaction/src/index.ts")>(
          "/packages/user-interaction/src/index.ts",
        ),
        modules.load<typeof import("../../packages/sqlite/src/index.ts")>(
          "/packages/sqlite/src/index.ts",
        ),
        modules.load<typeof import("../../packages/session-status/src/types.ts")>(
          "/packages/session-status/src/types.ts",
        ),
        modules.load<typeof import("../../packages/session-status/src/index.ts")>(
          "/packages/session-status/src/index.ts",
        ),
      ]);

    const open = () => {
      const scope = di.createRootScope();
      scope.provideAll([
        di.createDescriptor(sqlite.SqliteService, { path: dbPath }),
        digestMod.SessionDigestStore,
        interactionMod.InteractionHostService,
        statusNode.SessionStatusHostService,
      ]);
      return scope;
    };

    const field = statusMod.sessionStatusField;
    const first = open();
    try {
      const digests = first.get(digestMod.SessionDigestStore);
      const interactions = first.get(interactionMod.InteractionHostService);

      digests.get("s-running").set(field, statusMod.RunningSessionStatus.create({ step: "Tool" }));
      digests.get("s-waiting").set(field, statusMod.WaitingForUserSessionStatus.create({ reason: "Approval" }));
      digests.get("s-completed").set(field, statusMod.CompletedSessionStatus.create());

      interactions.register({
        id: "req-1",
        sessionId: "s-waiting",
        createdAt: 1000,
        request: interactionMod.UserInputInteraction.create({
          questions: [
            {
              id: "q1",
              header: "Confirm",
              question: "Proceed after restart?",
              options: [{ label: "Yes" }, { label: "No" }],
              multiSelect: false,
              allowCustom: false,
            },
          ],
        }),
      });

      await first.get(sqlite.SqliteService).flush();
    } finally {
      const db = first.get(sqlite.SqliteService);
      first.dispose();
      await db.close();
    }

    const second = open();
    try {
      const digests = second.get(digestMod.SessionDigestStore);
      const interactions = second.get(interactionMod.InteractionHostService);

      interactions.recoverFromSqlite();
      second.run(() => statusNode.recoverSessionStatuses());

      const recoveredRunning = digests.get("s-running").get(field);
      expect(recoveredRunning).toBeInstanceOf(statusMod.FailedSessionStatus);
      expect((recoveredRunning as InstanceType<typeof statusMod.FailedSessionStatus>).message).toBe(
        "Interrupted",
      );
      expect(digests.get("s-waiting").get(field)).toBeInstanceOf(
        statusMod.WaitingForUserSessionStatus,
      );
      expect(digests.get("s-completed").get(field)).toBeInstanceOf(statusMod.CompletedSessionStatus);

      // Pending interaction is restored and can be resolved after recovery.
      expect(interactions.active.items.get("s-waiting")).toHaveLength(1);
      expect(
        interactions.resolve("req-1", {
          status: "resolved",
          data: { answers: [{ id: "q1", selected: ["Yes"] }] },
        }),
      ).toBe(true);
      expect(interactions.active.items.get("s-waiting")).toBeUndefined();

      await second.get(sqlite.SqliteService).flush();
    } finally {
      await second.get(sqlite.SqliteService).close();
      second.dispose();
    }

    // Third restart verifies recovered FailedSessionStatus and resolved interaction were persisted.
    const third = open();
    try {
      const digests = third.get(digestMod.SessionDigestStore);
      const interactions = third.get(interactionMod.InteractionHostService);
      interactions.recoverFromSqlite();

      expect(digests.get("s-running").get(field)).toBeInstanceOf(statusMod.FailedSessionStatus);
      expect(interactions.active.items.get("s-waiting")).toBeUndefined();
    } finally {
      await third.get(sqlite.SqliteService).close();
      third.dispose();
    }
  } finally {
    await modules.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("recovers interrupted subagents as cancelled while preserving completed subagents", async () => {
  const directory = createTempDir("kimi-subagent-recovery-");
  const dbPath = join(directory, "subagents.db");
  const modules = await createHarnessModules();
  try {
    const [di, sqlite, subagentMod] = await Promise.all([
      modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      modules.load<typeof import("../../packages/sqlite/src/index.ts")>(
        "/packages/sqlite/src/index.ts",
      ),
      modules.load<typeof import("../../packages/kimi-subagent/src/index.ts")>(
        "/packages/kimi-subagent/src/index.ts",
      ),
    ]);

    const open = () => {
      const scope = di.createRootScope();
      scope.provide(di.createDescriptor(sqlite.SqliteService, { path: dbPath }));
      return scope;
    };

    const first = open();
    try {
      const db = first.get(sqlite.SqliteService);
      // Instantiate service once to ensure kimi_subagents schema exists, then seed mid-flight rows.
      const svcScope = first.createChild({ id: "session:s-1" });
      svcScope.provide(di.createDescriptor(subagentMod.KimiSubagentService, "s-1"));
      svcScope.get(subagentMod.KimiSubagentService);

      db.write(() => [
        [
          `INSERT INTO kimi_subagents (
            session_id, agent_id, parent_agent_id, context_id, profile_name, description,
            prompt, phase, tool_count, result_text, started_at, ended_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          "s-1",
          "agent-done",
          "root",
          "ctx-done",
          "coder",
          "Finished task",
          "do work",
          "completed",
          3,
          "all good",
          1000,
          2000,
        ],
        [
          `INSERT INTO kimi_subagents (
            session_id, agent_id, parent_agent_id, context_id, profile_name, description,
            prompt, phase, tool_count, started_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          "s-1",
          "agent-running",
          "root",
          "ctx-running",
          "coder",
          "In-flight task",
          "keep working",
          "running",
          1,
          1500,
        ],
      ]);
      await db.flush();
    } finally {
      await first.get(sqlite.SqliteService).close();
      first.dispose();
    }

    const second = open();
    try {
      const svcScope = second.createChild({ id: "session:s-1" });
      svcScope.provide(di.createDescriptor(subagentMod.KimiSubagentService, "s-1"));
      const subagents = svcScope.get(subagentMod.KimiSubagentService);

      const done = subagents.snapshot("agent-done");
      expect(done?.phase).toBe("completed");
      expect(done?.resultText).toBe("all good");

      const interrupted = subagents.snapshot("agent-running");
      expect(interrupted?.phase).toBe("cancelled");
      expect(interrupted?.stopReason).toBe("cancelled");
      expect(interrupted?.error).toBe("Session restarted before subagent completed.");
      expect(interrupted?.endedAt).toBeTypeOf("number");

      await second.get(sqlite.SqliteService).flush();
    } finally {
      await second.get(sqlite.SqliteService).close();
      second.dispose();
    }

    // Verify the recovered cancelled state was persisted back to SQLite.
    const third = open();
    try {
      const rows = third
        .get(sqlite.SqliteService)
        .read<{ phase: string; stop_reason: string | null }>(
          "SELECT phase, stop_reason FROM kimi_subagents WHERE agent_id = ?",
          "agent-running",
        );
      expect(rows).toEqual([{ phase: "cancelled", stop_reason: "cancelled" }]);
    } finally {
      await third.get(sqlite.SqliteService).close();
      third.dispose();
    }
  } finally {
    await modules.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("recovers an active goal as paused and restores active swarm mode across restarts", async () => {
  const directory = createTempDir("kimi-goal-swarm-recovery-");
  const dbPath = join(directory, "goal-swarm.db");
  const modules = await createHarnessModules();
  try {
    const [catalogMod, di, goalMod, slashMod, sqlite, subagentMod, swarmMod] =
      await Promise.all([
        modules.load<typeof import("../../packages/session-catalog/src/index.ts")>(
          "/packages/session-catalog/src/index.ts",
        ),
        modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
        modules.load<typeof import("../../packages/kimi-goal/src/index.ts")>(
          "/packages/kimi-goal/src/index.ts",
        ),
        modules.load<typeof import("../../packages/slash-commands/src/index.ts")>(
          "/packages/slash-commands/src/index.ts",
        ),
        modules.load<typeof import("../../packages/sqlite/src/index.ts")>(
          "/packages/sqlite/src/index.ts",
        ),
        modules.load<typeof import("../../packages/kimi-subagent/src/index.ts")>(
          "/packages/kimi-subagent/src/index.ts",
        ),
        modules.load<typeof import("../../packages/kimi-swarm/src/index.ts")>(
          "/packages/kimi-swarm/src/index.ts",
        ),
      ]);

    const open = () => {
      const scope = di.createRootScope();
      scope.provideAll([
        di.createDescriptor(sqlite.SqliteService, { path: dbPath }),
        catalogMod.SessionCatalog,
        slashMod.SlashCommandRegistry,
      ]);
      return scope;
    };

    const sessionId = "s-goal-swarm";

    const first = open();
    try {
      first.get(catalogMod.SessionCatalog).create({ id: sessionId, workspaceId: "ws-1" });
      const child = first.createChild({ id: `session:${sessionId}` });
      child.provideAll([
        di.createDescriptor(subagentMod.KimiSubagentService, sessionId),
        di.createDescriptor(goalMod.KimiGoalService, sessionId),
        di.createDescriptor(swarmMod.KimiSwarmService, sessionId),
      ]);

      const goal = child.get(goalMod.KimiGoalService);
      const swarm = child.get(swarmMod.KimiSwarmService);

      const created = goal.createGoal({ objective: "Ship persistence e2e tests" });
      expect(created.status).toBe("active");

      const mode = swarm.enter("command");
      expect(mode.active).toBe(true);

      await first.get(sqlite.SqliteService).flush();
    } finally {
      const db = first.get(sqlite.SqliteService);
      first.dispose();
      await db.close();
    }

    const second = open();
    try {
      const child = second.createChild({ id: `session:${sessionId}` });
      child.provideAll([
        di.createDescriptor(subagentMod.KimiSubagentService, sessionId),
        di.createDescriptor(goalMod.KimiGoalService, sessionId),
        di.createDescriptor(swarmMod.KimiSwarmService, sessionId),
      ]);

      const goal = child.get(goalMod.KimiGoalService);
      const swarm = child.get(swarmMod.KimiSwarmService);

      const recoveredGoal = goal.goalHost.value;
      expect(recoveredGoal?.objective).toBe("Ship persistence e2e tests");
      expect(recoveredGoal?.status).toBe("paused");
      expect(recoveredGoal?.terminalReason).toBe("Paused after session closed");

      const resumed = goal.resumeGoal({ triggerTurn: false });
      expect(resumed?.status).toBe("active");

      expect(swarm.modeHost.value.active).toBe(true);
      expect(swarm.modeHost.value.trigger).toBe("command");

      await second.get(sqlite.SqliteService).flush();

      // Simulate abrupt power loss while goal is still active (without disposing `second`).
      const third = open();
      try {
        const thirdChild = third.createChild({ id: `session:${sessionId}` });
        thirdChild.provideAll([
          di.createDescriptor(subagentMod.KimiSubagentService, sessionId),
          di.createDescriptor(goalMod.KimiGoalService, sessionId),
          di.createDescriptor(swarmMod.KimiSwarmService, sessionId),
        ]);
        const crashRecovered = thirdChild.get(goalMod.KimiGoalService).goalHost.value;
        expect(crashRecovered?.status).toBe("paused");
        expect(crashRecovered?.terminalReason).toBe("Paused after session reload");
      } finally {
        const db3 = third.get(sqlite.SqliteService);
        third.dispose();
        await db3.close();
      }
    } finally {
      const db2 = second.get(sqlite.SqliteService);
      second.dispose();
      await db2.close();
    }
  } finally {
    await modules.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
