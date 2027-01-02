import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vite-plus/test";
import * as di from "../../packages/di/src/index.ts";
import * as sqlite from "../../packages/sqlite/src/index.ts";

function createTempDir(prefix: string): string {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  return mkdtempSync(join(artifacts, prefix));
}

it("auto-flushes persistent SqliteService via debounce and maxWait, and skips borrowers/:memory:", async () => {
  const dir = createTempDir("sqlite-auto-flush-");
  const dbPath = join(dir, "store.db");
  vi.useFakeTimers();
  try {

    const scope = di.Scope.createRoot();
    scope.provide(
      di.createDescriptor(sqlite.SqliteService, {
        path: dbPath,
        autoFlush: { debounceMs: 40, maxWaitMs: 120 },
      }),
    );
    const store = scope.get(sqlite.SqliteService);
    expect(store.isPersistent).toBe(true);
    const flushSpy = vi.spyOn(store, "flush");
    await scope.ready();

    try {
      await store.ensureTable(
        sqlite.defineTable("CREATE TABLE items (id TEXT PRIMARY KEY, val TEXT NOT NULL)"),
      );

      // 1. Debounce flush after idle window.
      store.write("INSERT INTO items (id, val) VALUES (?, ?)", "1", "a");
      await vi.advanceTimersByTimeAsync(90);
      expect(flushSpy).toHaveBeenCalledTimes(1);

      // 2. Manual flush clears pending timers so it does not double-flush.
      store.write("INSERT INTO items (id, val) VALUES (?, ?)", "2", "b");
      await store.flush();
      expect(flushSpy).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(80);
      expect(flushSpy).toHaveBeenCalledTimes(2);

      // 3. Max-wait flush triggers even under continuous writes.
      for (let i = 0; i < 6; i++) {
        store.write("INSERT INTO items (id, val) VALUES (?, ?)", `c${i}`, "v");
        await vi.advanceTimersByTimeAsync(25);
      }
      expect(flushSpy.mock.calls.length).toBeGreaterThanOrEqual(3);

      // 4. Disabled autoFlush and :memory: do not schedule auto-flush.
      const disabledScope = di.Scope.createRoot();
      disabledScope.provide(
        di.createDescriptor(sqlite.SqliteService, { path: dbPath, autoFlush: false }),
      );
      const disabledStore = disabledScope.get(sqlite.SqliteService);
      expect(disabledStore.isPersistent).toBe(true);
      const disabledFlushSpy = vi.spyOn(disabledStore, "flush");
      await disabledScope.ready();
      disabledStore.write("INSERT INTO items (id, val) VALUES (?, ?)", "b1", "v");
      await vi.advanceTimersByTimeAsync(35);
      expect(disabledFlushSpy).not.toHaveBeenCalled();
      disabledScope.dispose();

      const memScope = di.Scope.createRoot();
      memScope.provide(
        di.createDescriptor(sqlite.SqliteService, {
          path: ":memory:",
          autoFlush: { debounceMs: 10, maxWaitMs: 20 },
        }),
      );
      const memStore = memScope.get(sqlite.SqliteService);
      expect(memStore.isPersistent).toBe(false);
      const memFlushSpy = vi.spyOn(memStore, "flush");
      await memScope.ready();
      await memStore.ensureTable(
        sqlite.defineTable("CREATE TABLE items (id TEXT PRIMARY KEY, val TEXT NOT NULL)"),
      );
      memStore.write("INSERT INTO items (id, val) VALUES (?, ?)", "m1", "v");
      await vi.advanceTimersByTimeAsync(35);
      expect(memFlushSpy).not.toHaveBeenCalled();
      memScope.dispose();
    } finally {
      scope.dispose();
    }
  } finally {
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  }
});
