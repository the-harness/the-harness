import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {
  DatabaseSync,
  type SQLInputValue,
  type SQLOutputValue,
  type StatementSync,
} from "node:sqlite";
import { onScopeDispose } from "reactivity";
import {
  backupDatabase,
  ensureSchemaTable,
  findColumnMismatches,
  hasIndexDiff,
  inspectTableSchema,
  readTableColumns,
  syncTableIndexes,
  type SqliteMigrationLoader,
  type SqliteTable,
} from "./migrations.ts";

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

export interface SqliteAutoFlushOptions {
  readonly debounceMs?: number;
  readonly maxWaitMs?: number;
}

export interface SqliteServiceOptions {
  readonly path: string;
  readonly autoFlush?: boolean | SqliteAutoFlushOptions;
}

type SqliteMutation = readonly [sql: string, ...values: SQLInputValue[]];

interface WriteFailure {
  readonly error: unknown;
}

const MAX_CACHED_STATEMENTS = 256;
const DEFAULT_AUTO_FLUSH_DEBOUNCE_MS = 2_000;
const DEFAULT_AUTO_FLUSH_MAX_WAIT_MS = 15_000;

interface AutoFlushState {
  readonly debounceMs: number;
  readonly maxWaitMs: number;
  readonly trigger: () => Promise<void>;
  debounceTimer?: ReturnType<typeof setTimeout>;
  maxWaitTimer?: ReturnType<typeof setTimeout>;
  flushing: boolean;
}

interface SqliteState {
  readonly db: DatabaseSync;
  readDb?: DatabaseSync;
  readonly readStatements: Map<string, StatementSync>;
  readonly path: string;
  readonly ensuredTables: WeakSet<SqliteTable>;
  readonly ensuredNamespaces: Map<string, number>;
  migrationChain: Promise<void>;
  schemaTableEnsured: boolean;
  backedUp: boolean;
  syncBatch?: SqliteMutation[];
  sealing?: Promise<void>;
  commitPromise?: Promise<WriteFailure | undefined>;
  resolveCommit?: (failure: WriteFailure | undefined) => void;
  failure?: WriteFailure;
  dirty: boolean;
  closing: boolean;
  readonly autoFlush?: AutoFlushState;
}

export class SqliteService {
  private readonly state: SqliteState;

  constructor(options: SqliteServiceOptions) {
    if (options.path !== ":memory:") {
      mkdirSync(dirname(options.path), { recursive: true });
    }
    const autoFlush =
      options.path !== ":memory:" && options.autoFlush !== false
        ? {
            debounceMs:
              typeof options.autoFlush === "object"
                ? (options.autoFlush.debounceMs ?? DEFAULT_AUTO_FLUSH_DEBOUNCE_MS)
                : DEFAULT_AUTO_FLUSH_DEBOUNCE_MS,
            maxWaitMs:
              typeof options.autoFlush === "object"
                ? (options.autoFlush.maxWaitMs ?? DEFAULT_AUTO_FLUSH_MAX_WAIT_MS)
                : DEFAULT_AUTO_FLUSH_MAX_WAIT_MS,
            trigger: () => this.flush(),
            flushing: false,
          }
        : undefined;
    // WAL lock upgrades can skip SQLite's busy handler. Give the retry loop the whole startup budget.
    this.state = {
      db: new DatabaseSync(options.path, { timeout: 0 }),
      readStatements: new Map(),
      path: options.path,
      ensuredTables: new WeakSet(),
      ensuredNamespaces: new Map(),
      migrationChain: Promise.resolve(),
      schemaTableEnsured: false,
      backedUp: false,
      dirty: false,
      closing: false,
      autoFlush,
    };
    try {
      enableWal(this.state.db);
      this.state.db.exec(`
        PRAGMA busy_timeout = ${busyTimeoutMs};
        PRAGMA synchronous = NORMAL;
      `);
    } catch (error) {
      try {
        this.state.db.close();
      } catch (closeError) {
        throw new AggregateError([error, closeError], "SQLite initialization and cleanup failed");
      }
      throw error;
    }
    onScopeDispose(() => {
      if (!this.state.closing) this.closeSync();
    });
  }

  get isPersistent(): boolean {
    return this.state.path !== ":memory:";
  }

  ensureTable(table: SqliteTable): Promise<void> {
    if (this.state.ensuredTables.has(table)) return Promise.resolve();
    return this.enqueueMigration(() => this.applyTable(table));
  }

  runMigrations(
    namespace: string,
    migrations: readonly SqliteMigrationLoader[],
  ): Promise<void> {
    if (this.state.ensuredNamespaces.get(namespace) === migrations.length) {
      return Promise.resolve();
    }
    return this.enqueueMigration(() => this.applyNamespaceMigrations(namespace, migrations));
  }

  async createVirtualTable(name: string, using: string): Promise<void> {
    const table = name.replaceAll('"', '""');
    this.state.db.prepare(`CREATE VIRTUAL TABLE IF NOT EXISTS "${table}" USING ${using}`).run();
    this.state.readStatements.clear();
  }

  async read<Row = Record<string, SQLOutputValue>>(sql: string, ...values: SQLInputValue[]): Promise<Row[]> {
    if (!/^\s*(SELECT|WITH)\b/i.test(sql)) throw new Error("Expected a SELECT query");
    if (this.state.sealing) await this.state.sealing;
    const reader = this.getReaderDb();
    if (reader) {
      return this.prepareRead(reader, sql).all(...values) as Row[];
    }
    this.state.db.exec("PRAGMA query_only = ON");
    try {
      return this.prepareRead(this.state.db, sql).all(...values) as Row[];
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
    this.checkpoint();
  }

  async close(): Promise<void> {
    this.state.closing = true;
    this.clearAutoFlushTimers();
    this.state.readStatements.clear();
    if (this.state.readDb?.isOpen) this.state.readDb.close();
    try {
      await this.flush();
    } finally {
      if (this.state.db.isOpen) this.state.db.close();
    }
  }

  private closeSync(): void {
    this.state.closing = true;
    this.clearAutoFlushTimers();
    this.state.readStatements.clear();
    if (this.state.readDb?.isOpen) this.state.readDb.close();
    if (this.state.syncBatch) this.sealSyncBatch(this.state.syncBatch);
    try {
      if (!this.state.failure) this.checkpoint();
    } finally {
      if (this.state.db.isOpen) this.state.db.close();
    }
  }

  private checkpoint(): void {
    this.clearAutoFlushTimers();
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

  private clearAutoFlushTimers(): void {
    const autoFlush = this.state.autoFlush;
    if (!autoFlush) return;
    if (autoFlush.debounceTimer !== undefined) {
      clearTimeout(autoFlush.debounceTimer);
      autoFlush.debounceTimer = undefined;
    }
    if (autoFlush.maxWaitTimer !== undefined) {
      clearTimeout(autoFlush.maxWaitTimer);
      autoFlush.maxWaitTimer = undefined;
    }
  }

  private scheduleAutoFlush(): void {
    const autoFlush = this.state.autoFlush;
    if (!autoFlush || this.state.closing) return;
    const run = () => {
      this.clearAutoFlushTimers();
      if (autoFlush.flushing || this.state.closing) return;
      autoFlush.flushing = true;
      void autoFlush
        .trigger()
        .catch((error) => {
          console.error("Failed to auto-flush SQLite:", error);
        })
        .finally(() => {
          autoFlush.flushing = false;
        });
    };
    if (autoFlush.debounceTimer !== undefined) clearTimeout(autoFlush.debounceTimer);
    autoFlush.debounceTimer = setTimeout(run, autoFlush.debounceMs);
    autoFlush.debounceTimer.unref();

    if (autoFlush.maxWaitTimer === undefined) {
      autoFlush.maxWaitTimer = setTimeout(run, autoFlush.maxWaitMs);
      autoFlush.maxWaitTimer.unref();
    }
  }

  private getReaderDb(): DatabaseSync | undefined {
    if (this.state.path === ":memory:") return undefined;
    if (!this.state.readDb || !this.state.readDb.isOpen) {
      const readDb = new DatabaseSync(this.state.path, { readOnly: true, timeout: busyTimeoutMs });
      readDb.exec(`PRAGMA busy_timeout = ${busyTimeoutMs};`);
      this.state.readDb = readDb;
      this.state.readStatements.clear();
    }
    return this.state.readDb;
  }

  private prepareRead(db: DatabaseSync, sql: string): StatementSync {
    let statement = this.state.readStatements.get(sql);
    if (!statement) {
      statement = db.prepare(sql);
      if (this.state.readStatements.size >= MAX_CACHED_STATEMENTS) {
        this.state.readStatements.clear();
      }
      this.state.readStatements.set(sql, statement);
    }
    return statement;
  }

  private enqueueMigration(task: () => Promise<void>): Promise<void> {
    const next = this.state.migrationChain.then(task);
    this.state.migrationChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private ensureBackupBeforeMigration(): void {
    if (this.state.backedUp || this.state.path === ":memory:") return;
    backupDatabase(this.state.db, this.state.path);
    this.state.backedUp = true;
  }

  private readNamespaceVersion(namespace: string): number | undefined {
    const row = this.state.db
      .prepare('SELECT version FROM "_sqlite_schema" WHERE namespace = ?')
      .get(namespace) as { readonly version: number } | undefined;
    return row?.version;
  }

  private writeNamespaceVersion(namespace: string, version: number): void {
    this.state.db
      .prepare(
        `INSERT INTO "_sqlite_schema" (namespace, version, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(namespace) DO UPDATE SET version = excluded.version, updated_at = excluded.updated_at`,
      )
      .run(namespace, version, Date.now());
  }

  private tableExists(name: string): boolean {
    return (
      this.state.db
        .prepare("SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name = ?")
        .get(name) !== undefined
    );
  }

  private ensureSchemaTableReady(): void {
    if (this.state.schemaTableEnsured) return;
    if (!this.tableExists("_sqlite_schema")) ensureSchemaTable(this.state.db);
    this.state.schemaTableEnsured = true;
  }

  private async applyTable(table: SqliteTable): Promise<void> {
    if (this.state.ensuredTables.has(table)) return;
    if (this.state.sealing) await this.state.sealing;

    const db = this.state.db;
    const parsed = inspectTableSchema(table.schema);
    const namespace = `table:${parsed.name}`;
    const targetVersion = table.migrations.length;

    this.ensureSchemaTableReady();

    const existsBefore = this.tableExists(parsed.name);
    const recordedBefore = this.readNamespaceVersion(namespace);

    if (
      existsBefore &&
      recordedBefore === targetVersion &&
      !hasIndexDiff(db, parsed.name, parsed.indexes)
    ) {
      this.state.ensuredTables.add(table);
      return;
    }

    let startVersion = 0;
    if (existsBefore) {
      if (recordedBefore !== undefined) {
        startVersion = recordedBefore;
      } else {
        const mismatches = findColumnMismatches(readTableColumns(db, parsed.name), parsed.columns);
        startVersion = mismatches.length === 0 ? targetVersion : 0;
      }
      if (startVersion > targetVersion) {
        throw new Error(
          `Table "${parsed.name}" schema version (${startVersion}) is newer than supported version (${targetVersion}). Please upgrade the application.`,
        );
      }
    }

    const pending =
      existsBefore && startVersion < targetVersion
        ? await Promise.all(table.migrations.slice(startVersion).map((load) => load()))
        : [];

    if (this.state.sealing) await this.state.sealing;
    if (pending.length > 0) this.ensureBackupBeforeMigration();

    db.exec("BEGIN IMMEDIATE");
    try {
      const existsNow = this.tableExists(parsed.name);
      if (!existsNow) {
        db.exec(table.schema);
        this.writeNamespaceVersion(namespace, targetVersion);
        db.exec("COMMIT");
        this.state.dirty = true;
        this.state.readStatements.clear();
        this.state.ensuredTables.add(table);
        return;
      }

      const recordedNow = this.readNamespaceVersion(namespace);
      let currentVersion: number;
      if (recordedNow !== undefined) {
        currentVersion = recordedNow;
      } else {
        const mismatches = findColumnMismatches(readTableColumns(db, parsed.name), parsed.columns);
        currentVersion = mismatches.length === 0 ? targetVersion : 0;
      }

      if (currentVersion > targetVersion) {
        throw new Error(
          `Table "${parsed.name}" schema version (${currentVersion}) is newer than supported version (${targetVersion}). Please upgrade the application.`,
        );
      }

      let mutated = false;
      if (currentVersion < targetVersion) {
        const offset = currentVersion - startVersion;
        if (offset < 0 || pending.length < targetVersion - startVersion) {
          throw new Error(
            `Table "${parsed.name}" version changed concurrently from ${startVersion} to ${currentVersion}; retry ensureTable()`,
          );
        }
        for (let i = offset; i < pending.length; i++) {
          pending[i]!.default.up(db);
        }
        const mismatches = findColumnMismatches(readTableColumns(db, parsed.name), parsed.columns);
        if (mismatches.length > 0) {
          throw new Error(
            `Table "${parsed.name}" schema after migrating to v${targetVersion} does not match schema.ts: ${mismatches.join("; ")}`,
          );
        }
        syncTableIndexes(db, parsed.name, parsed.indexes);
        this.writeNamespaceVersion(namespace, targetVersion);
        mutated = true;
      } else {
        if (recordedNow === undefined) {
          this.writeNamespaceVersion(namespace, targetVersion);
          mutated = true;
        }
        if (hasIndexDiff(db, parsed.name, parsed.indexes)) {
          syncTableIndexes(db, parsed.name, parsed.indexes);
          mutated = true;
        }
      }

      db.exec("COMMIT");
      if (mutated) {
        this.state.dirty = true;
        this.state.readStatements.clear();
      }
      this.state.ensuredTables.add(table);
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
  }

  private async applyNamespaceMigrations(
    namespace: string,
    migrations: readonly SqliteMigrationLoader[],
  ): Promise<void> {
    const targetVersion = migrations.length;
    if (this.state.ensuredNamespaces.get(namespace) === targetVersion) return;
    if (this.state.sealing) await this.state.sealing;

    const db = this.state.db;
    const key = `migration:${namespace}`;
    this.ensureSchemaTableReady();

    const recordedBefore = this.readNamespaceVersion(key);
    if (recordedBefore === targetVersion) {
      this.state.ensuredNamespaces.set(namespace, targetVersion);
      return;
    }

    const hasUserTables =
      db
        .prepare(
          "SELECT 1 AS present FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != '_sqlite_schema' LIMIT 1",
        )
        .get() !== undefined;

    if (recordedBefore === undefined && !hasUserTables) {
      db.exec("BEGIN IMMEDIATE");
      try {
        if (this.readNamespaceVersion(key) === undefined) {
          this.writeNamespaceVersion(key, targetVersion);
          this.state.dirty = true;
        }
        db.exec("COMMIT");
        this.state.ensuredNamespaces.set(namespace, targetVersion);
        return;
      } catch (error) {
        if (db.isTransaction) db.exec("ROLLBACK");
        throw error;
      }
    }

    const startVersion = recordedBefore ?? 0;
    if (startVersion > targetVersion) {
      throw new Error(
        `Migration namespace "${namespace}" version (${startVersion}) is newer than supported version (${targetVersion}). Please upgrade the application.`,
      );
    }

    const pending =
      startVersion < targetVersion
        ? await Promise.all(migrations.slice(startVersion).map((load) => load()))
        : [];

    if (this.state.sealing) await this.state.sealing;
    if (pending.length > 0) this.ensureBackupBeforeMigration();

    db.exec("BEGIN IMMEDIATE");
    try {
      const recordedNow = this.readNamespaceVersion(key);
      const currentVersion = recordedNow ?? 0;
      if (currentVersion > targetVersion) {
        throw new Error(
          `Migration namespace "${namespace}" version (${currentVersion}) is newer than supported version (${targetVersion}). Please upgrade the application.`,
        );
      }

      let mutated = false;
      if (currentVersion < targetVersion) {
        const offset = currentVersion - startVersion;
        if (offset < 0 || pending.length < targetVersion - startVersion) {
          throw new Error(
            `Migration namespace "${namespace}" version changed concurrently from ${startVersion} to ${currentVersion}`,
          );
        }
        for (let i = offset; i < pending.length; i++) {
          pending[i]!.default.up(db);
        }
        this.writeNamespaceVersion(key, targetVersion);
        mutated = true;
      } else if (recordedNow === undefined) {
        this.writeNamespaceVersion(key, targetVersion);
        mutated = true;
      }

      db.exec("COMMIT");
      if (mutated) {
        this.state.dirty = true;
        this.state.readStatements.clear();
      }
      this.state.ensuredNamespaces.set(namespace, targetVersion);
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
  }

  private throwIfFailed(): void {
    if (this.state.failure) throw this.state.failure.error;
  }

  private sealSyncBatch(syncBatch: SqliteMutation[]): void {
    if (this.state.syncBatch !== syncBatch) return;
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
      this.scheduleAutoFlush();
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
