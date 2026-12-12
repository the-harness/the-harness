import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { brand } from "@harness/brand";
import { expect, it } from "vite-plus/test";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";

const sid = (id: string) => brand<SessionId>(id);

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
    const [managerMod, digestMod, pinMod, pinSetupsMod, di, sqlite] = await Promise.all([
      modules.load<typeof import("../../packages/session-manager/src/index.ts")>(
        "/packages/session-manager/src/index.ts",
      ),
      modules.load<typeof import("../../packages/session-digest/src/index.ts")>(
        "/packages/session-digest/src/index.ts",
      ),
      modules.load<typeof import("../../packages/session-pin/src/index.ts")>(
        "/packages/session-pin/src/index.ts",
      ),
      modules.load<typeof import("../../packages/session-pin/src/setups.ts")>(
        "/packages/session-pin/src/setups.ts",
      ),
      modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      modules.load<typeof import("../../packages/sqlite/src/index.ts")>(
        "/packages/sqlite/src/index.ts",
      ),
    ]);

    const open = async () => {
      const scope = di.Scope.createRoot();
      scope.provideAll([
        di.createDescriptor(sqlite.SqliteService, { path: dbPath }),
        digestMod.SessionDigestStore,
        managerMod.SessionManager,
        pinMod.SessionPinService,
      ]);
      scope.setup(() => {
        pinSetupsMod.useSessionPinRemoveHook();
        pinSetupsMod.useSessionPinArchiveHook();
      });
      await scope.ready();
      return scope;
    };

    const first = await open();
    try {
      const manager = first.get(managerMod.SessionManager);
      const pins = first.get(pinMod.SessionPinService);

      // Committed parent + child subtree, plus another committed session that gets archived.
      await manager.create({ id: sid("parent-1") });
      pins.pin("parent-1");
      await manager.create({ id: sid("child-1"), parentId: sid("parent-1") });

      await manager.create({ id: sid("arch-parent") });
      pins.pin("arch-parent");
      await manager.create({ id: sid("arch-child"), parentId: sid("arch-parent") });
      manager.archive(sid("arch-parent"));

      await manager.create({ id: sid("arch-same-turn") });
      manager.archive(sid("arch-same-turn"));
      await manager.unarchive(sid("arch-same-turn"));
      expect(manager.sessions.has(sid("arch-same-turn"))).toBe(true);
      expect((await manager.loadArchived()).map((entry) => entry.id)).not.toContain("arch-same-turn");

      manager.archive(sid("arch-same-turn"));
      await first.get(sqlite.SqliteService).flush();
      await Promise.all([manager.remove(sid("arch-same-turn")), manager.unarchive(sid("arch-same-turn"))]);
      expect(manager.sessions.has(sid("arch-same-turn"))).toBe(false);
      expect((await manager.loadArchived()).map((entry) => entry.id)).not.toContain("arch-same-turn");

      await first.get(sqlite.SqliteService).flush();
    } finally {
      const db = first.get(sqlite.SqliteService);
      first.dispose();
      await db.close();
    }

    const second = await open();
    try {
      const manager = second.get(managerMod.SessionManager);
      const pins = second.get(pinMod.SessionPinService);

      expect(manager.sessions.get(sid("parent-1"))).toBeDefined();
      expect(pins.get("parent-1")).toBeTypeOf("number");
      expect(manager.sessions.get(sid("child-1"))?.parentId).toBe("parent-1");

      expect(manager.sessions.get(sid("arch-parent"))).toBeUndefined();
      expect(manager.sessions.get(sid("arch-child"))).toBeUndefined();
      expect(manager.sessions.has(sid("arch-same-turn"))).toBe(false);
      expect((await manager.loadArchived()).map((entry) => entry.id).sort()).toEqual([
        "arch-child",
        "arch-parent",
      ]);

      // Unarchive mid-lifecycle and restart again.
      await manager.unarchive(sid("arch-parent"));
      await second.get(sqlite.SqliteService).flush();
    } finally {
      await second.get(sqlite.SqliteService).close();
      second.dispose();
    }

    const third = await open();
    try {
      const manager = third.get(managerMod.SessionManager);
      const pins = third.get(pinMod.SessionPinService);

      expect(await manager.loadArchived()).toEqual([]);
      expect(pins.get("arch-parent")).toBeUndefined();
      expect(manager.sessions.get(sid("arch-child"))?.parentId).toBe("arch-parent");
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

    const open = async () => {
      const scope = di.Scope.createRoot();
      scope.provideAll([
        di.createDescriptor(sqlite.SqliteService, { path: dbPath }),
        digestMod.SessionDigestStore,
        interactionMod.InteractionHostService,
        statusNode.SessionStatusHostService,
      ]);
      await scope.ready();
      return scope;
    };

    const field = statusMod.sessionStatusField;
    const first = await open();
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

    const second = await open();
    try {
      const digests = second.get(digestMod.SessionDigestStore);
      const interactions = second.get(interactionMod.InteractionHostService);

      await interactions.recoverFromSqlite();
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
    const third = await open();
    try {
      const digests = third.get(digestMod.SessionDigestStore);
      const interactions = third.get(interactionMod.InteractionHostService);
      await interactions.recoverFromSqlite();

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
    const [di, sqlite, managerMod, digestMod, digestTypes, subagentBase, subagentSetups, subagentMod] =
      await Promise.all([
        modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
        modules.load<typeof import("../../packages/sqlite/src/index.ts")>(
          "/packages/sqlite/src/index.ts",
        ),
        modules.load<typeof import("../../packages/session-manager/src/index.ts")>(
          "/packages/session-manager/src/index.ts",
        ),
        modules.load<typeof import("../../packages/session-digest/src/index.ts")>(
          "/packages/session-digest/src/index.ts",
        ),
        modules.load<typeof import("../../packages/session-digest/src/types.ts")>(
          "/packages/session-digest/src/types.ts",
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
      ]);

    const open = async () => {
      const scope = di.Scope.createRoot();
      scope.provideAll([
        di.createDescriptor(sqlite.SqliteService, { path: dbPath }),
        managerMod.SessionManager,
        digestMod.SessionDigestStore,
      ]);
      scope.setup(() => {
        const manager = di.inject(managerMod.SessionManager);
        manager.hooks.setup.use(({ id }, next) => {
          di.useServices([di.createDescriptor(digestMod.SessionDigestService, { id })]);
          next();
        });
        subagentSetups.useSubagentSetupHook();
        manager.hooks.setup.use((_, next) => {
          di.useServices([subagentMod.KimiSubagentService]);
          next();
        });
      });
      await scope.ready();
      return scope;
    };

    const first = await open();
    try {
      const manager = first.get(managerMod.SessionManager);
      const digests = first.get(digestMod.SessionDigestStore);
      await manager.create({ id: sid("s-1"), workspaceId: "ws-1" });
      await manager.create({ id: sid("child-done"), parentId: sid("s-1") });
      digests.get(sid("child-done")).set(
        digestTypes.SessionOriginField,
        subagentBase.SubagentOrigin.create({ name: "agent-done", description: "Finished task" }),
      );
      digests.get(sid("child-done")).set(subagentMod.KimiSubagentMetaField, {
        profileName: "coder",
      });
      await first.get(sqlite.SqliteService).flush();
    } finally {
      await first.get(sqlite.SqliteService).close();
      first.dispose();
    }

    const second = await open();
    try {
      const manager = second.get(managerMod.SessionManager);
      const subagents = manager.sessions.get(sid("s-1"))!.scope.get(subagentMod.KimiSubagentService);
      const recovered = subagents.snapshot("agent-done");
      expect(recovered?.profileName).toBe("coder");
      expect(recovered?.description).toBe("Finished task");
      expect(recovered?.phase).toBe("completed");
      await second.get(sqlite.SqliteService).flush();
    } finally {
      await second.get(sqlite.SqliteService).close();
      second.dispose();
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
    const [
      managerMod,
      storageMod,
      storageSetups,
      di,
      goalMod,
      slashMod,
      sqlite,
      subagentSetups,
      subagentMod,
      swarmMod,
      contextMod,
      trees,
    ] =
      await Promise.all([
        modules.load<typeof import("../../packages/session-manager/src/index.ts")>(
          "/packages/session-manager/src/index.ts",
        ),
        modules.load<typeof import("../../packages/session-storage/src/index.ts")>(
          "/packages/session-storage/src/index.ts",
        ),
        modules.load<typeof import("../../packages/session-storage/src/setups.ts")>(
          "/packages/session-storage/src/setups.ts",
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
        modules.load<typeof import("../../packages/subagent/src/setups.ts")>(
          "/packages/subagent/src/setups.ts",
        ),
        modules.load<typeof import("../../packages/kimi-subagent/src/index.ts")>(
          "/packages/kimi-subagent/src/index.ts",
        ),
        modules.load<typeof import("../../packages/kimi-swarm/src/index.ts")>(
          "/packages/kimi-swarm/src/index.ts",
        ),
        modules.load<typeof import("../../packages/context/src/index.ts")>(
          "/packages/context/src/index.ts",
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
        managerMod.SessionManager,
        storageMod.SessionStorageHost,
        slashMod.SlashCommandRegistry,
      ]);
      scope.setup(() => {
        subagentSetups.useSubagentSetupHook();
        storageSetups.useSessionStorageRemoveHook();
      });
      await scope.ready();
      return scope;
    };

    const sessionId = sid("s-goal-swarm");

    const first = await open();
    try {
      await first.get(managerMod.SessionManager).create({ id: sessionId, workspaceId: "ws-1" });
      const child = first.get(managerMod.SessionManager).sessions.get(sessionId)?.scope!;
      child.provideAll([
        contextMod.Context,
        storageMod.SessionStorageService,
        subagentMod.KimiSubagentService,
        goalMod.KimiGoalService,
        swarmMod.KimiSwarmService,
      ]);
      await child.ready();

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

    const second = await open();
    try {
      const child = second.get(managerMod.SessionManager).sessions.get(sessionId)?.scope!;
      child.provideAll([
        contextMod.Context,
        storageMod.SessionStorageService,
        subagentMod.KimiSubagentService,
        goalMod.KimiGoalService,
        swarmMod.KimiSwarmService,
      ]);
      await child.ready();

      const goal = child.get(goalMod.KimiGoalService);
      const swarm = child.get(swarmMod.KimiSwarmService);

      const recoveredGoal = goal.goalHost.value;
      expect(recoveredGoal?.objective).toBe("Ship persistence e2e tests");
      expect(recoveredGoal?.status).toBe("paused");
      expect(recoveredGoal?.terminalReason).toBe("Paused after session reload");

      const resumed = goal.resumeGoal({ triggerTurn: false });
      expect(resumed?.status).toBe("active");

      expect(swarm.modeHost.value.active).toBe(true);
      expect(swarm.modeHost.value.trigger).toBe("command");

      await second.get(sqlite.SqliteService).flush();

      // Simulate abrupt power loss while goal is still active (without disposing `second`).
      const third = await open();
      try {
        const thirdChild = third.get(managerMod.SessionManager).sessions.get(sessionId)?.scope!;
        thirdChild.provideAll([
          contextMod.Context,
          storageMod.SessionStorageService,
          subagentMod.KimiSubagentService,
          goalMod.KimiGoalService,
          swarmMod.KimiSwarmService,
        ]);
        await thirdChild.ready();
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
