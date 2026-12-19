import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

function createTempDir(prefix: string): string {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  return mkdtempSync(join(artifacts, prefix));
}

function runCrashWorker(dbPath: string, mode: string) {
  return spawnSync(process.execPath, [join(process.cwd(), "tests/sqlite/power-loss.worker.ts"), dbPath, mode], {
    stdio: "pipe",
  });
}

it("recovers committed batches and discards unflushed synchronous writes after SIGKILL", async () => {
  const directory = createTempDir("sqlite-sigkill-unflushed-");
  const dbPath = join(directory, "storage.db");
  const modules = await createHarnessModules();
  try {
    const crashed = runCrashWorker(dbPath, "sigkill-unflushed-batch");
    expect(crashed.signal).toBe("SIGKILL");

    const [di, sqlite] = await Promise.all([
      modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      modules.load<typeof import("../../packages/sqlite/src/index.ts")>("/packages/sqlite/src/index.ts"),
    ]);

    const scope = di.Scope.createRoot();
    scope.provide(di.createDescriptor(sqlite.SqliteService, { path: dbPath }));
    const storage = scope.get(sqlite.SqliteService);
    try {
      expect(await storage.read("SELECT id, seq, payload FROM events ORDER BY seq ASC")).toEqual([
        { id: "committed-1", seq: 1, payload: "ok" },
      ]);

      storage.write("INSERT INTO events (id, seq, payload) VALUES (?, ?, ?)", "after-recovery", 2, "recovered");
      await storage.flush();

      expect(await storage.read("SELECT id, seq, payload FROM events ORDER BY seq ASC")).toEqual([
        { id: "committed-1", seq: 1, payload: "ok" },
        { id: "after-recovery", seq: 2, payload: "recovered" },
      ]);
    } finally {
      await storage.close();
      scope.dispose();
    }
  } finally {
    await modules.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("leaves no partial batch when SIGKILL happens inside a later write's prepare()", async () => {
  const directory = createTempDir("sqlite-sigkill-prepare-");
  const dbPath = join(directory, "storage.db");
  const modules = await createHarnessModules();
  try {
    const crashed = runCrashWorker(dbPath, "sigkill-mid-prepare");
    expect(crashed.signal).toBe("SIGKILL");

    const [di, sqlite] = await Promise.all([
      modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      modules.load<typeof import("../../packages/sqlite/src/index.ts")>("/packages/sqlite/src/index.ts"),
    ]);

    const scope = di.Scope.createRoot();
    scope.provide(di.createDescriptor(sqlite.SqliteService, { path: dbPath }));
    const storage = scope.get(sqlite.SqliteService);
    try {
      expect(await storage.read("SELECT id FROM events ORDER BY seq ASC")).toEqual([{ id: "committed-1" }]);
    } finally {
      await storage.close();
      scope.dispose();
    }
  } finally {
    await modules.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("recovers committed WAL frames when a power loss leaves a torn WAL tail on disk", async () => {
  const directory = createTempDir("sqlite-torn-wal-");
  const dbPath = join(directory, "storage.db");
  const walPath = `${dbPath}-wal`;
  const modules = await createHarnessModules();
  try {
    const crashed = runCrashWorker(dbPath, "sigkill-after-flush-leave-wal");
    expect(crashed.signal).toBe("SIGKILL");
    expect(existsSync(walPath)).toBe(true);
    expect(statSync(walPath).size).toBeGreaterThan(0);

    // Simulate a torn/corrupted trailing WAL frame from sudden power loss.
    appendFileSync(walPath, Buffer.from("torn-wal-frame-bytes-without-valid-checksum"));

    const [di, sqlite] = await Promise.all([
      modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      modules.load<typeof import("../../packages/sqlite/src/index.ts")>("/packages/sqlite/src/index.ts"),
    ]);

    const scope = di.Scope.createRoot();
    scope.provide(di.createDescriptor(sqlite.SqliteService, { path: dbPath }));
    const storage = scope.get(sqlite.SqliteService);
    try {
      expect(await storage.read("SELECT id, seq FROM events ORDER BY seq ASC")).toEqual([
        { id: "wal-1", seq: 1 },
        { id: "wal-2", seq: 2 },
      ]);

      storage.write("INSERT INTO events (id, seq, payload) VALUES (?, ?, ?)", "wal-3", 3, "third");
      await storage.flush();
      expect(await storage.read("SELECT id FROM events ORDER BY seq ASC")).toEqual([
        { id: "wal-1" },
        { id: "wal-2" },
        { id: "wal-3" },
      ]);
    } finally {
      await storage.close();
      scope.dispose();
    }
  } finally {
    await modules.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("rolls back the entire synchronous batch on commit constraint failure and prevents later writes from leapfrogging", async () => {
  const directory = createTempDir("sqlite-batch-rollback-");
  const dbPath = join(directory, "storage.db");
  const modules = await createHarnessModules();
  try {
    const [di, sqlite] = await Promise.all([
      modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      modules.load<typeof import("../../packages/sqlite/src/index.ts")>("/packages/sqlite/src/index.ts"),
    ]);

    const open = () => {
      const scope = di.Scope.createRoot();
      scope.provide(di.createDescriptor(sqlite.SqliteService, { path: dbPath }));
      return { scope, storage: scope.get(sqlite.SqliteService) };
    };

    const first = open();
    try {
      await first.storage.ensureTable(sqlite.defineTable("CREATE TABLE items (id TEXT PRIMARY KEY)"));
      first.storage.write("INSERT INTO items (id) VALUES (?)", "seed");
      await first.storage.flush();

      // Same synchronous batch: first insert is valid, second violates PRIMARY KEY.
      first.storage.write("INSERT INTO items (id) VALUES (?)", "new-in-failed-batch");
      first.storage.write("INSERT INTO items (id) VALUES (?)", "seed");
      await expect(first.storage.flush()).rejects.toThrow();

      // Subsequent write after failed batch must also be rejected, never leapfrogging.
      expect(() =>
        first.storage.write("INSERT INTO items (id) VALUES (?)", "leapfrog"),
      ).toThrow();
    } finally {
      try {
        await first.storage.close().catch(() => {});
      } finally {
        first.scope.dispose();
      }
    }

    const second = open();
    try {
      expect(await second.storage.read("SELECT id FROM items ORDER BY id ASC")).toEqual([{ id: "seed" }]);
      second.storage.write("INSERT INTO items (id) VALUES (?)", "post-restart");
      await second.storage.flush();
      expect(await second.storage.read("SELECT id FROM items ORDER BY id ASC")).toEqual([
        { id: "post-restart" },
        { id: "seed" },
      ]);
    } finally {
      await second.storage.close();
      second.scope.dispose();
    }
  } finally {
    await modules.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

it("rejects subsequent writes in the same turn when an earlier prepare() throws and is caught", async () => {
  const directory = createTempDir("sqlite-prepare-throw-");
  const dbPath = join(directory, "storage.db");
  const modules = await createHarnessModules();
  try {
    const [di, sqlite] = await Promise.all([
      modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      modules.load<typeof import("../../packages/sqlite/src/index.ts")>("/packages/sqlite/src/index.ts"),
    ]);

    const open = () => {
      const scope = di.Scope.createRoot();
      scope.provide(di.createDescriptor(sqlite.SqliteService, { path: dbPath }));
      return { scope, storage: scope.get(sqlite.SqliteService) };
    };

    const first = open();
    try {
      await first.storage.ensureTable(sqlite.defineTable("CREATE TABLE items (id TEXT PRIMARY KEY)"));
      first.storage.write("INSERT INTO items (id) VALUES (?)", "first-in-turn");
      expect(() => first.storage.write("SELECT 1")).toThrow("Expected a SQLite data mutation");

      expect(() =>
        first.storage.write("INSERT INTO items (id) VALUES (?)", "after-catch"),
      ).toThrow("Expected a SQLite data mutation");
      await expect(first.storage.flush()).rejects.toThrow("Expected a SQLite data mutation");
    } finally {
      try {
        await first.storage.close().catch(() => {});
      } finally {
        first.scope.dispose();
      }
    }

    const second = open();
    try {
      expect(await second.storage.read("SELECT id FROM items")).toEqual([]);
    } finally {
      await second.storage.close();
      second.scope.dispose();
    }
  } finally {
    await modules.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
