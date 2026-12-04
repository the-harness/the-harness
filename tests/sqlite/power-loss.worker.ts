import { createDescriptor, createRootScope } from "../../packages/di/src/index.ts";
import { SqliteService } from "../../packages/sqlite/src/index.ts";

const [dbPath, mode] = process.argv.slice(2);
if (!dbPath || !mode) {
  throw new Error("Expected <dbPath> <mode>");
}

const scope = createRootScope();
scope.provide(createDescriptor(SqliteService, { path: dbPath }));
const sqlite = scope.get(SqliteService);

sqlite.createTable("events", "id TEXT PRIMARY KEY, seq INTEGER NOT NULL, payload TEXT NOT NULL");

if (mode === "sigkill-unflushed-batch") {
  sqlite.write(() => [["INSERT INTO events (id, seq, payload) VALUES (?, ?, ?)", "committed-1", 1, "ok"]]);
  await sqlite.flush();

  // Enqueue a synchronous multi-write batch and die before microtask flush runs.
  sqlite.write(() => [["INSERT INTO events (id, seq, payload) VALUES (?, ?, ?)", "unflushed-1", 2, "lost"]]);
  sqlite.write(() => [["INSERT INTO events (id, seq, payload) VALUES (?, ?, ?)", "unflushed-2", 3, "lost"]]);
  process.kill(process.pid, "SIGKILL");
} else if (mode === "sigkill-mid-prepare") {
  sqlite.write(() => [["INSERT INTO events (id, seq, payload) VALUES (?, ?, ?)", "committed-1", 1, "ok"]]);
  await sqlite.flush();

  sqlite.write(() => [["INSERT INTO events (id, seq, payload) VALUES (?, ?, ?)", "partial-1", 2, "lost"]]);
  sqlite.write(() => {
    process.kill(process.pid, "SIGKILL");
    return [["INSERT INTO events (id, seq, payload) VALUES (?, ?, ?)", "partial-2", 3, "lost"]];
  });
} else if (mode === "sigkill-after-flush-leave-wal") {
  sqlite.write(() => [
    ["INSERT INTO events (id, seq, payload) VALUES (?, ?, ?)", "wal-1", 1, "first"],
    ["INSERT INTO events (id, seq, payload) VALUES (?, ?, ?)", "wal-2", 2, "second"],
  ]);
  await sqlite.flush();
  // Terminate abruptly without checkpointing/closing so -wal and -shm remain on disk.
  process.kill(process.pid, "SIGKILL");
} else {
  throw new Error(`Unknown mode: ${mode}`);
}
