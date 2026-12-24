import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

function createTempDir(prefix: string): string {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  return mkdtempSync(join(artifacts, prefix));
}

async function loadModules() {
  const harness = await createHarnessModules();
  const [di, sqlite] = await Promise.all([
    harness.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
    harness.load<typeof import("../../packages/sqlite/src/index.ts")>(
      "/packages/sqlite/src/index.ts",
    ),
  ]);
  return { harness, di, sqlite };
}

it("creates new tables directly from schema without invoking migration loaders", async () => {
  const dir = createTempDir("sqlite-mig-fresh-");
  const dbPath = join(dir, "store.db");
  const { harness, di, sqlite } = await loadModules();
  try {
    let loaderCalled = false;
    const table = sqlite.defineTable(
      `
CREATE TABLE items (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL DEFAULT ''
);
CREATE INDEX idx_items_label ON items (label);
`,
      [
        async () => {
          loaderCalled = true;
          return {
            default: sqlite.defineMigration((db) => {
              db.exec("ALTER TABLE items ADD COLUMN label TEXT NOT NULL DEFAULT ''");
            }),
          };
        },
      ],
    );

    const scope = di.Scope.createRoot();
    scope.provide(di.createDescriptor(sqlite.SqliteService, { path: dbPath }));
    const store = scope.get(sqlite.SqliteService);
    try {
      await store.ensureTable(table);
      expect(loaderCalled).toBe(false);
      expect(
        await store.read<{ version: number }>(
          'SELECT version FROM "_sqlite_schema" WHERE namespace = ?',
          "table:items",
        ),
      ).toEqual([{ version: 1 }]);
      expect(readdirSync(dir).filter((f) => f.startsWith("store.db.backup-"))).toEqual([]);
    } finally {
      await store.close();
      scope.dispose();
    }
  } finally {
    await harness.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("adopts an existing legacy table that already matches schema without running migrations or backing up", async () => {
  const dir = createTempDir("sqlite-mig-adopt-");
  const dbPath = join(dir, "store.db");
  const seed = new DatabaseSync(dbPath);
  seed.exec("CREATE TABLE items (id TEXT PRIMARY KEY, label TEXT NOT NULL DEFAULT ''); INSERT INTO items VALUES ('a', 'hello')");
  seed.close();

  const { harness, di, sqlite } = await loadModules();
  try {
    let loaderCalled = false;
    const table = sqlite.defineTable(
      `
CREATE TABLE items (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL DEFAULT ''
);
`,
      [
        async () => {
          loaderCalled = true;
          return { default: sqlite.defineMigration(() => {}) };
        },
      ],
    );

    const scope = di.Scope.createRoot();
    scope.provide(di.createDescriptor(sqlite.SqliteService, { path: dbPath }));
    const store = scope.get(sqlite.SqliteService);
    try {
      await store.ensureTable(table);
      expect(loaderCalled).toBe(false);
      expect(await store.read("SELECT id, label FROM items")).toEqual([{ id: "a", label: "hello" }]);
      expect(
        await store.read<{ version: number }>(
          'SELECT version FROM "_sqlite_schema" WHERE namespace = ?',
          "table:items",
        ),
      ).toEqual([{ version: 1 }]);
      expect(readdirSync(dir).filter((f) => f.startsWith("store.db.backup-"))).toEqual([]);
    } finally {
      await store.close();
      scope.dispose();
    }
  } finally {
    await harness.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("upgrades a legacy table across multiple versions with intermediate columns and creates a rolling backup", async () => {
  const dir = createTempDir("sqlite-mig-multi-");
  const dbPath = join(dir, "store.db");
  const seed = new DatabaseSync(dbPath);
  seed.exec("CREATE TABLE records (id TEXT PRIMARY KEY, raw TEXT NOT NULL); INSERT INTO records VALUES ('1', 'alpha:beta')");
  seed.close();

  const { harness, di, sqlite } = await loadModules();
  try {
    const table = sqlite.defineTable(
      `
CREATE TABLE records (
  id TEXT PRIMARY KEY,
  first_part TEXT NOT NULL,
  second_part TEXT NOT NULL
);
CREATE INDEX idx_records_first ON records (first_part);
`,
      [
        async () => ({
          default: sqlite.defineMigration((db) => {
            db.exec("ALTER TABLE records ADD COLUMN mid TEXT");
            const update = db.prepare("UPDATE records SET mid = ? WHERE id = ?");
            for (const row of db.prepare("SELECT id, raw FROM records").all() as Array<{
              id: string;
              raw: string;
            }>) {
              update.run(row.raw.toUpperCase(), row.id);
            }
            db.exec("ALTER TABLE records DROP COLUMN raw");
          }),
        }),
        async () => ({
          default: sqlite.defineMigration((db) => {
            db.exec(`
              CREATE TABLE records_next (
                id TEXT PRIMARY KEY,
                first_part TEXT NOT NULL,
                second_part TEXT NOT NULL
              )
            `);
            const insert = db.prepare(
              "INSERT INTO records_next (id, first_part, second_part) VALUES (?, ?, ?)",
            );
            for (const row of db.prepare("SELECT id, mid FROM records").all() as Array<{
              id: string;
              mid: string;
            }>) {
              const [first = "", second = ""] = row.mid.split(":");
              insert.run(row.id, first, second);
            }
            db.exec("DROP TABLE records");
            db.exec("ALTER TABLE records_next RENAME TO records");
          }),
        }),
      ],
    );

    const scope = di.Scope.createRoot();
    scope.provide(di.createDescriptor(sqlite.SqliteService, { path: dbPath }));
    const store = scope.get(sqlite.SqliteService);
    try {
      await store.ensureTable(table);
      expect(await store.read("SELECT id, first_part, second_part FROM records")).toEqual([
        { id: "1", first_part: "ALPHA", second_part: "BETA" },
      ]);
      expect(
        await store.read<{ name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'records' AND sql IS NOT NULL",
        ),
      ).toEqual([{ name: "idx_records_first" }]);
      const backups = readdirSync(dir).filter((f) => f.startsWith("store.db.backup-"));
      expect(backups).toHaveLength(1);
    } finally {
      await store.close();
      scope.dispose();
    }
  } finally {
    await harness.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("rejects opening a table whose persisted schema version is newer than supported", async () => {
  const dir = createTempDir("sqlite-mig-downgrade-");
  const dbPath = join(dir, "store.db");
  const { harness, di, sqlite } = await loadModules();
  try {
    const v1 = sqlite.defineTable(
      `
CREATE TABLE notes (
  id TEXT PRIMARY KEY,
  body TEXT NOT NULL DEFAULT ''
);
`,
      [async () => ({ default: sqlite.defineMigration(() => {}) })],
    );
    const v0 = sqlite.defineTable(`
CREATE TABLE notes (
  id TEXT PRIMARY KEY
);
`);

    const scope = di.Scope.createRoot();
    scope.provide(di.createDescriptor(sqlite.SqliteService, { path: dbPath }));
    const store = scope.get(sqlite.SqliteService);
    try {
      await store.ensureTable(v1);
      await expect(store.ensureTable(v0)).rejects.toThrow("newer than supported version");
    } finally {
      await store.close();
      scope.dispose();
    }
  } finally {
    await harness.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("rolls back a migration when post-migration columns drift from schema and keeps SqliteService usable for HMR recovery", async () => {
  const dir = createTempDir("sqlite-mig-drift-hmr-");
  const dbPath = join(dir, "store.db");
  const { harness, di, sqlite } = await loadModules();
  try {
    const v0 = sqlite.defineTable("CREATE TABLE docs (id TEXT PRIMARY KEY);");
    const brokenV1 = sqlite.defineTable(
      `
CREATE TABLE docs (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT ''
);
`,
      [async () => ({ default: sqlite.defineMigration(() => {}) })],
    );
    const fixedV1 = sqlite.defineTable(
      `
CREATE TABLE docs (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL DEFAULT ''
);
`,
      [
        async () => ({
          default: sqlite.defineMigration((db) => {
            db.exec("ALTER TABLE docs ADD COLUMN title TEXT NOT NULL DEFAULT ''");
          }),
        }),
      ],
    );

    const ownerScope = di.Scope.createRoot();
    ownerScope.provide(di.createDescriptor(sqlite.SqliteService, { path: dbPath }));
    const owner = ownerScope.get(sqlite.SqliteService);

    const borrowedScope = di.Scope.createRoot();
    borrowedScope.provide(di.createDescriptor(sqlite.SqliteService, { source: owner }));
    const borrowed = borrowedScope.get(sqlite.SqliteService);
    try {
      await owner.ensureTable(v0);
      owner.write("INSERT INTO docs (id) VALUES (?)", "d1");
      await owner.flush();

      // Broken migration fails verification and rolls back without poisoning the shared connection.
      await expect(borrowed.ensureTable(brokenV1)).rejects.toThrow('missing column "title"');

      // Normal writes and a fixed HMR retry both succeed on the same connection.
      borrowed.write("INSERT INTO docs (id) VALUES (?)", "d2");
      await borrowed.ensureTable(fixedV1);
      expect(await borrowed.read("SELECT id, title FROM docs ORDER BY id")).toEqual([
        { id: "d1", title: "" },
        { id: "d2", title: "" },
      ]);
    } finally {
      await borrowed.close();
      borrowedScope.dispose();
      await owner.close();
      ownerScope.dispose();
    }
  } finally {
    await harness.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("synchronizes declared indexes automatically when table indexes change", async () => {
  const dir = createTempDir("sqlite-mig-indexes-");
  const dbPath = join(dir, "store.db");
  const { harness, di, sqlite } = await loadModules();
  try {
    const initial = sqlite.defineTable(`
CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL
);
CREATE INDEX idx_tasks_old ON tasks (status);
`);
    const updated = sqlite.defineTable(`
CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL
);
CREATE INDEX idx_tasks_new ON tasks (status, id);
`);

    const scope = di.Scope.createRoot();
    scope.provide(di.createDescriptor(sqlite.SqliteService, { path: dbPath }));
    const store = scope.get(sqlite.SqliteService);
    try {
      await store.ensureTable(initial);
      await store.ensureTable(updated);
      expect(
        await store.read<{ name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'tasks' AND sql IS NOT NULL",
        ),
      ).toEqual([{ name: "idx_tasks_new" }]);
    } finally {
      await store.close();
      scope.dispose();
    }
  } finally {
    await harness.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("skips cross-table runMigrations on fresh databases and runs pending steps on existing databases", async () => {
  const dir = createTempDir("sqlite-mig-cross-");
  const freshPath = join(dir, "fresh.db");
  const existingPath = join(dir, "existing.db");
  const seed = new DatabaseSync(existingPath);
  seed.exec("CREATE TABLE source (id TEXT PRIMARY KEY, val TEXT NOT NULL); INSERT INTO source VALUES ('k1', 'v1')");
  seed.close();

  const { harness, di, sqlite } = await loadModules();
  try {
    let freshRuns = 0;
    const freshScope = di.Scope.createRoot();
    freshScope.provide(di.createDescriptor(sqlite.SqliteService, { path: freshPath }));
    const freshStore = freshScope.get(sqlite.SqliteService);
    try {
      await freshStore.runMigrations("core", [
        async () => ({
          default: sqlite.defineMigration(() => {
            freshRuns++;
          }),
        }),
      ]);
      expect(freshRuns).toBe(0);
    } finally {
      await freshStore.close();
      freshScope.dispose();
    }

    const existingScope = di.Scope.createRoot();
    existingScope.provide(di.createDescriptor(sqlite.SqliteService, { path: existingPath }));
    const existingStore = existingScope.get(sqlite.SqliteService);
    try {
      const m1 = async () => ({
        default: sqlite.defineMigration((db) => {
          db.exec("CREATE TABLE IF NOT EXISTS target (id TEXT PRIMARY KEY, val TEXT NOT NULL)");
          db.exec("INSERT OR IGNORE INTO target (id, val) SELECT id, val FROM source");
        }),
      });
      await existingStore.runMigrations("core", [m1]);
      expect(await existingStore.read("SELECT id, val FROM target")).toEqual([{ id: "k1", val: "v1" }]);

      // Downgrade guard on namespace migrations.
      await expect(existingStore.runMigrations("core", [])).rejects.toThrow(
        "newer than supported version",
      );
    } finally {
      await existingStore.close();
      existingScope.dispose();
    }
  } finally {
    await harness.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("detects column DEFAULT value mismatches during schema validation", async () => {
  const dir = createTempDir("sqlite-mig-default-");
  const dbPath = join(dir, "store.db");
  const seed = new DatabaseSync(dbPath);
  seed.exec("CREATE TABLE items (id TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT 'pending')");
  seed.close();

  const { harness, di, sqlite } = await loadModules();
  try {
    const table = sqlite.defineTable(
      `
CREATE TABLE items (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'active'
);
`,
      [async () => ({ default: sqlite.defineMigration(() => {}) })],
    );

    const scope = di.Scope.createRoot();
    scope.provide(di.createDescriptor(sqlite.SqliteService, { path: dbPath }));
    const store = scope.get(sqlite.SqliteService);
    try {
      await expect(store.ensureTable(table)).rejects.toThrow(
        'column "status" DEFAULT mismatch',
      );
    } finally {
      await store.close();
      scope.dispose();
    }
  } finally {
    await harness.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
