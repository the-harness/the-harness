import {
  DatabaseSync,
  type SQLInputValue,
  type SQLOutputValue,
  type StatementSync,
} from "node:sqlite";
import { onScopeDispose } from "reactivity";

const busyTimeoutMs = 5000;
const sqliteBusy = 5;

function enableWal(db: DatabaseSync): void {
  const deadline = performance.now() + busyTimeoutMs;
  const wait = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  for (;;) {
    try {
      db.exec("PRAGMA journal_mode = WAL");
      return;
    } catch (error) {
      if (!(error instanceof Error) || !("errcode" in error) || error.errcode !== sqliteBusy) {
        throw error;
      }
      const delay = Math.min(20, deadline - performance.now());
      if (delay > 0) Atomics.wait(wait, 0, 0, delay);
      if (performance.now() >= deadline) throw error;
    }
  }
}

export type SqliteServiceOptions =
  | { readonly path: string; readonly schemaVersion?: number }
  | { readonly source: SqliteService };

type SqliteMutation = readonly [sql: string, ...values: SQLInputValue[]];

interface WriteFailure {
  readonly error: unknown;
}

interface SqliteState {
  readonly db: DatabaseSync;
  syncBatch?: SqliteMutation[];
  sealing?: Promise<void>;
  commitPromise?: Promise<WriteFailure | undefined>;
  resolveCommit?: (failure: WriteFailure | undefined) => void;
  failure?: WriteFailure;
  dirty: boolean;
  closing: boolean;
}

export class SqliteService {
  private readonly state: SqliteState;
  private readonly ownsConnection: boolean;

  constructor(options: SqliteServiceOptions) {
    this.ownsConnection = "path" in options;
    if ("source" in options) {
      this.state = options.source.state;
      return;
    }
    // WAL lock upgrades can skip SQLite's busy handler. Give the retry loop the whole startup budget.
    this.state = {
      db: new DatabaseSync(options.path, { timeout: 0 }),
      dirty: false,
      closing: false,
    };
    try {
      enableWal(this.state.db);
      this.state.db.exec(`
        PRAGMA busy_timeout = ${busyTimeoutMs};
        PRAGMA synchronous = NORMAL;
      `);
      if (options.schemaVersion !== undefined) {
        if (!Number.isInteger(options.schemaVersion) || options.schemaVersion <= 0) {
          throw new Error(`Invalid SQLite schemaVersion: ${options.schemaVersion}`);
        }
        const row = this.state.db.prepare("PRAGMA user_version").get() as
          | { readonly user_version: number }
          | undefined;
        const currentVersion = row?.user_version ?? 0;
        const hasTables =
          this.state.db
            .prepare(
              "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' LIMIT 1",
            )
            .get() !== undefined;
        if (currentVersion === 0 && !hasTables) {
          this.state.db.exec(`PRAGMA user_version = ${options.schemaVersion}`);
        } else if (currentVersion !== options.schemaVersion) {
          throw new Error(
            `Database schema version mismatch at ${options.path}: expected ${options.schemaVersion}, got ${currentVersion}.`,
          );
        }
      }
    } catch (error) {
      try {
        this.state.db.close();
      } catch (closeError) {
        throw new AggregateError([error, closeError], "SQLite initialization and cleanup failed");
      }
      throw error;
    }
    onScopeDispose(() => {
      if (!this.state.closing) void this.close().catch(console.error);
    });
  }

  async createTable(name: string, definition: string): Promise<void> {
    const table = name.replaceAll('"', '""');
    this.state.db.prepare(`CREATE TABLE IF NOT EXISTS "${table}" (${definition})`).run();
  }

  async createVirtualTable(name: string, using: string): Promise<void> {
    const table = name.replaceAll('"', '""');
    this.state.db.prepare(`CREATE VIRTUAL TABLE IF NOT EXISTS "${table}" USING ${using}`).run();
  }

  async createIndex(name: string, on: string): Promise<void> {
    const index = name.replaceAll('"', '""');
    this.state.db.prepare(`CREATE INDEX IF NOT EXISTS "${index}" ON ${on}`).run();
  }

  async read<Row = Record<string, SQLOutputValue>>(sql: string, ...values: SQLInputValue[]): Promise<Row[]> {
    if (!/^\s*(SELECT|WITH)\b/i.test(sql)) throw new Error("Expected a SELECT query");
    this.state.db.exec("PRAGMA query_only = ON");
    try {
      return this.state.db.prepare(sql).all(...values) as Row[];
    } finally {
      this.state.db.exec("PRAGMA query_only = OFF");
    }
  }

  write(sql: string, ...values: SQLInputValue[]): void {
    this.throwIfFailed();
    if (this.state.closing) throw new Error("SQLite service is closing");
    try {
      if (!/^\s*(INSERT|UPDATE|DELETE|REPLACE|WITH)\b/i.test(sql)) {
        throw new Error("Expected a SQLite data mutation");
      }
      if (!this.state.syncBatch) {
        const syncBatch: SqliteMutation[] = [];
        this.state.syncBatch = syncBatch;
        if (!this.state.commitPromise) {
          this.state.commitPromise = new Promise<WriteFailure | undefined>((resolve) => {
            this.state.resolveCommit = resolve;
          });
        }
        this.state.sealing = Promise.resolve().then(() => this.sealSyncBatch(syncBatch));
      }
      const parameters = values.map((value) =>
        ArrayBuffer.isView(value)
          ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice()
          : value,
      );
      this.state.syncBatch.push([sql, ...parameters]);
    } catch (error) {
      this.state.failure = { error };
      throw error;
    }
  }

  async flush(): Promise<void> {
    const sealing = this.state.sealing;
    const commitPromise = this.state.commitPromise;
    if (sealing) await sealing;
    const failure = this.state.failure ?? (await commitPromise);
    if (failure) throw failure.error;
    if (this.state.dirty && this.state.db.isOpen) {
      this.state.db.exec(`
        PRAGMA synchronous = FULL;
        PRAGMA fullfsync = ON;
        PRAGMA wal_checkpoint(FULL);
        PRAGMA fullfsync = OFF;
        PRAGMA synchronous = NORMAL;
      `);
      this.state.dirty = false;
    }
  }

  async close(): Promise<void> {
    if (!this.ownsConnection) return this.flush();
    this.state.closing = true;
    try {
      await this.flush();
    } finally {
      if (this.state.db.isOpen) this.state.db.close();
    }
  }

  private throwIfFailed(): void {
    if (this.state.failure) throw this.state.failure.error;
  }

  private sealSyncBatch(syncBatch: SqliteMutation[]): void {
    this.state.syncBatch = undefined;
    this.state.sealing = undefined;
    if (!this.state.failure && syncBatch.length > 0) {
      this.commit(syncBatch);
    }
    const resolve = this.state.resolveCommit;
    this.state.commitPromise = undefined;
    this.state.resolveCommit = undefined;
    resolve?.(this.state.failure);
  }

  private commit(batch: SqliteMutation[]): void {
    const statements = new Map<string, StatementSync>();
    try {
      this.state.db.exec("BEGIN IMMEDIATE");
      for (const [sql, ...values] of batch) {
        let statement = statements.get(sql);
        if (!statement) {
          statement = this.state.db.prepare(sql);
          // prepare compiles only the first statement; the remainder may contain semicolons, whitespace, and SQL comments.
          const tail = sql.slice(statement.sourceSQL.length);
          if (/[^\s;]/.test(tail.replace(/--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/g, ""))) {
            throw new Error("Expected a single statement per SQLite mutation");
          }
          statements.set(sql, statement);
        }
        statement.run(...values);
      }
      this.state.db.exec("COMMIT");
      this.state.dirty = true;
    } catch (error) {
      this.state.failure = { error };
      try {
        if (this.state.db.isTransaction) this.state.db.exec("ROLLBACK");
      } catch (rollbackError) {
        this.state.db.close();
        this.state.failure = {
          error: new AggregateError([error, rollbackError], "SQLite rollback failed"),
        };
      }
      console.error("SQLite persistence stopped", this.state.failure.error);
    }
  }
}
