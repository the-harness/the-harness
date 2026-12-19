```ts
type SqliteServiceOptions =
  | { readonly path: string } // Owns SQLite file or ":memory:" connection
  | { readonly source: SqliteService }; // Borrows the same connection and write queue; scope disposal does not close the connection

type SqliteMigrationDb = Pick<DatabaseSync, "exec" | "prepare">;
type SqliteMigrationLoader = () => Promise<{ readonly default: SqliteMigration }>;

defineTable(schema: string, migrations?: readonly SqliteMigrationLoader[]): SqliteTable; // Declares a table blueprint (single CREATE TABLE + optional indexes) and lazy migration loaders
defineMigration(up: (db: SqliteMigrationDb) => void): SqliteMigration; // Declares a synchronous migration step

class SqliteService {
  constructor(options: SqliteServiceOptions);
  ensureTable(table: SqliteTable): Promise<void>; // Creates a new table from schema, or upgrades an existing table via pending migrations, syncs indexes, and verifies final columns
  runMigrations(namespace: string, migrations: readonly SqliteMigrationLoader[]): Promise<void>; // Runs pending cross-table migrations tracked under namespace
  createVirtualTable(name: string, using: string): Promise<void>; // Initialize virtual table (e.g. FTS5)
  write(sql: string, ...values: SQLInputValue[]): void; // Snapshot params and enqueue. Commits atomically per synchronous segment; stops subsequent commits on any failure
  read<Row = Record<string, SQLOutputValue>>(sql: string, ...values: SQLInputValue[]): Promise<Row[]>; // Awaits any pending synchronous batch seal (without fsync), then queries committed data
  flush(): Promise<void>; // Wait for accepted batches at call time to flush to disk; rejects if the batch fails to enqueue or commit
  close(): Promise<void>; // Owner stops accepting writes and closes connection; borrowers only await pending batches
}
```
