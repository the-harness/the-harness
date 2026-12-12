```ts
type SqliteServiceOptions =
  | { readonly path: string; readonly schemaVersion?: number } // Owns SQLite file or ":memory:" connection; optionally validates PRAGMA user_version
  | { readonly source: SqliteService }; // Borrows the same connection and write queue; scope disposal does not close the connection

class SqliteService {
  constructor(options: SqliteServiceOptions);
  createTable(name: string, definition: string): Promise<void>; // Initialize table schema
  createVirtualTable(name: string, using: string): Promise<void>; // Initialize virtual table (e.g. FTS5)
  createIndex(name: string, on: string): Promise<void>; // Initialize index
  write(sql: string, ...values: SQLInputValue[]): void; // Snapshot params and enqueue. Commits atomically per synchronous segment; stops subsequent commits on any failure
  read<Row = Record<string, SQLOutputValue>>(sql: string, ...values: SQLInputValue[]): Promise<Row[]>; // Query committed data without waiting for the write queue
  flush(): Promise<void>; // Wait for accepted batches at call time to flush to disk; rejects if the batch fails to enqueue or commit
  close(): Promise<void>; // Owner stops accepting writes and closes connection; borrowers only await pending batches
}
```
