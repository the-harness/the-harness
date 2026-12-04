import {
  DatabaseSync,
  type SQLInputValue,
  type SQLOutputValue,
  type StatementSync,
} from "node:sqlite";
import { onScopeDispose } from "reactivity";

const busyTimeoutMs = 5000;
const sqliteBusy = 5;
const groupCommitDelayMs = 100;
const groupCommitMaxMutations = 256;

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
  | { readonly path: string }
  | { readonly source: SqliteService };

export type SqliteMutation = readonly [sql: string, ...values: SQLInputValue[]];

interface WriteFailure {
  readonly error: unknown;
}

interface SqliteState {
  readonly db: DatabaseSync;
  syncBatch?: SqliteMutation[][];
  sealing?: Promise<void>;
  commitQueue: SqliteMutation[][];
  commitQueueMutations: number;
  commitTimer?: ReturnType<typeof setTimeout>;
  commitPromise?: Promise<WriteFailure | undefined>;
  resolveCommit?: (failure: WriteFailure | undefined) => void;
  failure?: WriteFailure;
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
      commitQueue: [],
      commitQueueMutations: 0,
      closing: false,
    };
    try {
      enableWal(this.state.db);
      this.state.db.exec(`
        PRAGMA busy_timeout = ${busyTimeoutMs};
        PRAGMA synchronous = FULL;
        PRAGMA fullfsync = ON;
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
      if (!this.state.closing) void this.close().catch(console.error);
    });
  }

  createTable(name: string, definition: string): void {
    const table = name.replaceAll('"', '""');
    this.state.db.prepare(`CREATE TABLE IF NOT EXISTS "${table}" (${definition})`).run();
  }

  read<Row = Record<string, SQLOutputValue>>(sql: string, ...values: SQLInputValue[]): Row[] {
    if (!/^\s*(SELECT|WITH)\b/i.test(sql)) throw new Error("Expected a SELECT query");
    this.state.db.exec("PRAGMA query_only = ON");
    try {
      return this.state.db.prepare(sql).all(...values) as Row[];
    } finally {
      this.state.db.exec("PRAGMA query_only = OFF");
    }
  }

  write(prepare: () => readonly SqliteMutation[]): void {
    this.throwIfFailed();
    if (this.state.closing) throw new Error("SQLite service is closing");
    try {
      if (!this.state.syncBatch) {
        const syncBatch: SqliteMutation[][] = [];
        this.state.syncBatch = syncBatch;
        if (!this.state.commitPromise) {
          this.state.commitPromise = new Promise<WriteFailure | undefined>((resolve) => {
            this.state.resolveCommit = resolve;
          });
        }
        this.state.sealing = Promise.resolve().then(() => this.sealSyncBatch(syncBatch));
      }
      // prepare 可重入，先保留本次调用在批次中的位置。
      const mutations: SqliteMutation[] = [];
      this.state.syncBatch.push(mutations);
      for (const [sql, ...values] of prepare()) {
        if (!/^\s*(INSERT|UPDATE|DELETE|REPLACE|WITH)\b/i.test(sql)) {
          throw new Error("Expected a SQLite data mutation");
        }
        const parameters = values.map((value) =>
          ArrayBuffer.isView(value)
            ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice()
            : value,
        );
        mutations.push([sql, ...parameters]);
      }
      this.throwIfFailed();
    } catch (error) {
      this.state.failure = { error };
      throw error;
    }
  }

  async flush(): Promise<void> {
    const sealing = this.state.sealing;
    const commitPromise = this.state.commitPromise;
    if (sealing) await sealing;
    if (this.state.commitQueue.length > 0 || this.state.commitTimer !== undefined) {
      this.drainCommitQueue();
    }
    const failure = this.state.failure ?? (await commitPromise);
    if (failure) throw failure.error;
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

  private sealSyncBatch(syncBatch: SqliteMutation[][]): void {
    this.state.syncBatch = undefined;
    this.state.sealing = undefined;
    if (this.state.failure) {
      // 当前同步段入队失败：丢弃本段，但仍落盘此前已合法受理的批次。
      this.drainCommitQueue();
      return;
    }
    const mutations = syncBatch.flat();
    if (mutations.length > 0) {
      this.state.commitQueue.push(mutations);
      this.state.commitQueueMutations += mutations.length;
    }
    if (this.state.closing || this.state.commitQueueMutations >= groupCommitMaxMutations) {
      this.drainCommitQueue();
      return;
    }
    if (this.state.commitQueue.length === 0) {
      if (!this.state.commitTimer) this.finishCommitCycle();
      return;
    }
    if (!this.state.commitTimer) {
      // 固定窗口从首批入队开始计时，不重置 deadline。
      this.state.commitTimer = setTimeout(() => {
        this.state.commitTimer = undefined;
        this.drainCommitQueue();
      }, groupCommitDelayMs);
    }
  }

  private drainCommitQueue(): void {
    if (this.state.commitTimer !== undefined) {
      clearTimeout(this.state.commitTimer);
      this.state.commitTimer = undefined;
    }
    const batches = this.state.commitQueue;
    this.state.commitQueue = [];
    this.state.commitQueueMutations = 0;
    const mutations = batches.flat();
    if (mutations.length > 0) {
      this.commit(mutations);
    }
    this.finishCommitCycle();
  }

  private finishCommitCycle(): void {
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
          // prepare 只编译第一条语句。其余部分可以包含分号、空白和 SQL 注释。
          const tail = sql.slice(statement.sourceSQL.length);
          if (/[^\s;]/.test(tail.replace(/--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/g, ""))) {
            throw new Error("Expected a single statement per SQLite mutation");
          }
          statements.set(sql, statement);
        }
        statement.run(...values);
      }
      this.state.db.exec("COMMIT");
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
