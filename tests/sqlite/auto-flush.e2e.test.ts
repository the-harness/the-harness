import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

function createTempDir(prefix: string): string {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  return mkdtempSync(join(artifacts, prefix));
}

it("auto-flushes persistent SqliteService via debounce and maxWait, and skips borrowers/:memory:", async () => {
  const dir = createTempDir("sqlite-auto-flush-");
  const dbPath = join(dir, "store.db");
  const harness = await createHarnessModules();
  try {
    const [di, sqlite, setups] = await Promise.all([
      harness.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      harness.load<typeof import("../../packages/sqlite/src/index.ts")>("/packages/sqlite/src/index.ts"),
      harness.load<typeof import("../../packages/sqlite/src/setups.ts")>(
        "/packages/sqlite/src/setups.ts",
      ),
    ]);

    const scope = di.Scope.createRoot();
    scope.provide(di.createDescriptor(sqlite.SqliteService, { path: dbPath }));
    const store = scope.get(sqlite.SqliteService);
    expect(store.isPersistent).toBe(true);
    const flushSpy = vi.spyOn(store, "flush");

    scope.setup(() => {
      setups.useSqliteAutoFlush({ debounceMs: 40, maxWaitMs: 120 });
    });
    await scope.ready();

    try {
      await store.ensureTable(
        sqlite.defineTable("CREATE TABLE items (id TEXT PRIMARY KEY, val TEXT NOT NULL)"),
      );

      // 1. Debounce flush after idle window.
      store.write("INSERT INTO items (id, val) VALUES (?, ?)", "1", "a");
      await new Promise((resolve) => setTimeout(resolve, 90));
      expect(flushSpy).toHaveBeenCalledTimes(1);

      // 2. Manual flush clears pending timers so it does not double-flush.
      store.write("INSERT INTO items (id, val) VALUES (?, ?)", "2", "b");
      await store.flush();
      expect(flushSpy).toHaveBeenCalledTimes(2);
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(flushSpy).toHaveBeenCalledTimes(2);

      // 3. Max-wait flush triggers even under continuous writes.
      for (let i = 0; i < 6; i++) {
        store.write("INSERT INTO items (id, val) VALUES (?, ?)", `c${i}`, "v");
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect(flushSpy.mock.calls.length).toBeGreaterThanOrEqual(3);

      // 4. Borrower and :memory: report isPersistent === false and do not schedule auto-flush.
      const borrowerScope = di.Scope.createRoot();
      borrowerScope.provide(di.createDescriptor(sqlite.SqliteService, { source: store }));
      const borrower = borrowerScope.get(sqlite.SqliteService);
      expect(borrower.isPersistent).toBe(false);
      const borrowerFlushSpy = vi.spyOn(borrower, "flush");
      borrowerScope.setup(() => {
        setups.useSqliteAutoFlush({ debounceMs: 10, maxWaitMs: 20 });
      });
      await borrowerScope.ready();
      borrower.write("INSERT INTO items (id, val) VALUES (?, ?)", "b1", "v");
      await new Promise((resolve) => setTimeout(resolve, 35));
      expect(borrowerFlushSpy).not.toHaveBeenCalled();
      borrowerScope.dispose();

      const memScope = di.Scope.createRoot();
      memScope.provide(di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }));
      const memStore = memScope.get(sqlite.SqliteService);
      expect(memStore.isPersistent).toBe(false);
      const memFlushSpy = vi.spyOn(memStore, "flush");
      memScope.setup(() => {
        setups.useSqliteAutoFlush({ debounceMs: 10, maxWaitMs: 20 });
      });
      await memScope.ready();
      await memStore.ensureTable(
        sqlite.defineTable("CREATE TABLE items (id TEXT PRIMARY KEY, val TEXT NOT NULL)"),
      );
      memStore.write("INSERT INTO items (id, val) VALUES (?, ?)", "m1", "v");
      await new Promise((resolve) => setTimeout(resolve, 35));
      expect(memFlushSpy).not.toHaveBeenCalled();
      memScope.dispose();
    } finally {
      await store.close();
      scope.dispose();
    }
  } finally {
    await harness.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
