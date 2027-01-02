```ts
interface SqliteAutoFlushOptions {
  readonly debounceMs?: number; // Debounce window after a commit before flushing (default 2000ms)
  readonly maxWaitMs?: number; // Maximum wait before forcing a flush during continuous writes (default 15000ms)
}

interface SqliteServiceOptions {
  readonly path: string; // SQLite file path or ":memory:"; auto-creates parent directories
  readonly autoFlush?: boolean | SqliteAutoFlushOptions; // Enabled by default for file-backed databases
}

type SqliteMigrationDb = Pick<DatabaseSync, "exec" | "prepare">;
type SqliteMigrationLoader = () => Promise<{ readonly default: SqliteMigration }>;

defineTable(schema: string, migrations?: readonly SqliteMigrationLoader[]): SqliteTable; // Declares a table blueprint (single CREATE TABLE + optional indexes) and lazy migration loaders
defineMigration(up: (db: SqliteMigrationDb) => void): SqliteMigration; // Declares a synchronous migration step

class SqliteService {
  readonly isPersistent: boolean; // True when backed by a file path (not ":memory:")
  constructor(options: SqliteServiceOptions);
  ensureTable(table: SqliteTable): Promise<void>; // Creates a new table from schema, or upgrades an existing table via pending migrations, syncs indexes, and verifies final columns
  runMigrations(namespace: string, migrations: readonly SqliteMigrationLoader[]): Promise<void>; // Runs pending cross-table migrations tracked under namespace
  createVirtualTable(name: string, using: string): Promise<void>; // Initialize virtual table (e.g. FTS5)
  write(sql: string, ...values: SQLInputValue[]): void; // Snapshot params and enqueue. Commits atomically per synchronous segment; stops subsequent commits on any failure
  read<Row = Record<string, SQLOutputValue>>(sql: string, ...values: SQLInputValue[]): Promise<Row[]>; // Awaits any pending synchronous batch seal (without fsync), then queries committed data
  flush(): Promise<void>; // Wait for accepted batches at call time to flush to disk; rejects if the batch fails to enqueue or commit
  close(): Promise<void>; // Stops accepting writes, flushes pending batches, and closes connection
}
```
