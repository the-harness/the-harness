import { AsyncLocalStorage } from "node:async_hooks";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  createDescriptor,
  CurrentScope,
  inject,
  onServiceInit,
  optionalInject,
  type Scope,
} from "@harness/di";
import { Job, JobService, type JobContext } from "@harness/jobs";
import { defineTable, SqliteService } from "@harness/sqlite";
import { SyncedArrayHost } from "@harness/state-sync";
import { ExtensibleVariants, type SerializedVariant } from "@harness/variants";
import {
  onScopeDispose,
  shallowReactive,
  shallowRef,
  watch,
  type Ref,
} from "reactivity";
import { nextCronAt, parseCronExpression } from "./cron.ts";
import {
  AutomationState,
  resolveAutomationStateBase,
  serializeAutomationStateData,
} from "./state.ts";
import type {
  AutomationDefinition,
  AutomationHealthStatus,
  AutomationMisfirePolicy,
  AutomationRunInfo,
  AutomationRunStatus,
  AutomationSnapshot,
  CronScheduleOptions,
  RunAutomationOptions,
} from "./types.ts";

const DEFAULT_RESTART_LIMIT = 5;
const DEFAULT_MISFIRE_GRACE_MS = 5 * 60_000;
const MAX_WAKE_SLICE_MS = 60_000;

const statesTable = defineTable(`
  CREATE TABLE IF NOT EXISTS automation_states (
    id TEXT PRIMARY KEY,
    enabled INTEGER NOT NULL DEFAULT 1,
    consecutive_interrupts INTEGER NOT NULL DEFAULT 0,
    fault_error TEXT,
    updated_at INTEGER NOT NULL
  )
`);

const kvStatesTable = defineTable(`
  CREATE TABLE IF NOT EXISTS automation_kv_states (
    automation_id TEXT PRIMARY KEY,
    variant_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  )
`);

const schedulesTable = defineTable(`
  CREATE TABLE IF NOT EXISTS automation_schedules (
    id TEXT PRIMARY KEY,
    automation_id TEXT NOT NULL,
    last_fired_at INTEGER,
    next_run_at INTEGER,
    updated_at INTEGER NOT NULL
  )
`);

const runsTable = defineTable(`
  CREATE TABLE IF NOT EXISTS automation_runs (
    run_id TEXT PRIMARY KEY,
    automation_id TEXT NOT NULL,
    source TEXT NOT NULL,
    status TEXT NOT NULL,
    scheduled_at INTEGER,
    started_at INTEGER NOT NULL,
    finished_at INTEGER,
    summary TEXT,
    error TEXT,
    log_path TEXT,
    meta_json TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_automation_runs_aid_started
    ON automation_runs (automation_id, started_at DESC)
`);

interface PersistedStateRow {
  readonly id: string;
  enabled: boolean;
  consecutiveInterrupts: number;
  faultError?: string;
}

interface PersistedScheduleRow {
  readonly id: string;
  readonly automationId: string;
  lastFiredAt?: number;
  nextRunAt?: number;
}

interface ActiveScheduleEntry {
  readonly id: string;
  readonly automationId: string;
  readonly kind: "cron" | "every" | "at";
  readonly options?: CronScheduleOptions;
  readonly fn: (signal: AbortSignal) => Promise<void> | void;
  nextRunAt?: number;
  lastFiredAt?: number;
  lastHandledAt?: number;
  running: boolean;
}

interface RegisteredStateBinding {
  readonly reset: () => void;
  readonly ref: Ref<AutomationState>;
}

interface RegisteredAutomation {
  readonly def: AutomationDefinition;
  scope?: Scope;
  loadError?: string;
  lastRun?: AutomationRunInfo;
  stateBinding?: RegisteredStateBinding;
}

interface ActiveRunEntry {
  readonly info: AutomationRunInfo;
  readonly job: AutomationRunJob;
}

const runLogContext = new AsyncLocalStorage<(message: string) => void>();

export function logAutomation(message: string): void {
  runLogContext.getStore()?.(message);
}

class AutomationRunJob extends Job<void> {
  constructor(
    private readonly fn: (signal: AbortSignal) => Promise<void> | void,
  ) {
    super();
  }

  protected async run(ctx: JobContext<void>): Promise<void> {
    await this.fn(ctx.abortSignal);
  }
}

class AutomationContextToken {
  constructor(readonly id: string) {}
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function parseMetaJson(raw: string | null | undefined): Record<string, unknown> | undefined {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function toRunInfo(row: Record<string, unknown>): AutomationRunInfo {
  return {
    id: String(row.run_id),
    automationId: String(row.automation_id),
    source: String(row.source),
    status: String(row.status) as AutomationRunStatus,
    scheduledAt: typeof row.scheduled_at === "number" ? row.scheduled_at : undefined,
    startedAt: Number(row.started_at),
    finishedAt: typeof row.finished_at === "number" ? row.finished_at : undefined,
    summary: typeof row.summary === "string" ? row.summary : undefined,
    error: typeof row.error === "string" ? row.error : undefined,
    logPath: typeof row.log_path === "string" ? row.log_path : undefined,
    meta: parseMetaJson(typeof row.meta_json === "string" ? row.meta_json : undefined),
  };
}

export class AutomationService {
  readonly itemsHost = new SyncedArrayHost<AutomationSnapshot>();
  readonly activeRunsHost = new SyncedArrayHost<AutomationRunInfo>();
  automationsDir?: string;

  private readonly sqlite = inject(SqliteService);
  private readonly jobs = inject(JobService);
  private readonly currentScope = inject(CurrentScope);

  private readonly automations = shallowReactive(new Map<string, RegisteredAutomation>());
  private readonly persistedStates = new Map<string, PersistedStateRow>();
  private readonly persistedKvStates = new Map<string, string>();
  private readonly persistedSchedules = new Map<string, PersistedScheduleRow>();
  private readonly activeSchedules = new Map<string, ActiveScheduleEntry>();
  private readonly activeRuns = new Map<string, ActiveRunEntry>();
  private readonly deferredRegistrations: AutomationDefinition[] = [];

  private initialized = false;
  private disposed = false;
  private wakeTimer: ReturnType<typeof setTimeout> | undefined;
  private scheduleSeq = 0;
  private directoryReloader: (() => Promise<void>) | undefined;

  constructor() {
    onServiceInit(() => this.init());
    onScopeDispose(() => {
      this.disposed = true;
      if (this.wakeTimer !== undefined) {
        clearTimeout(this.wakeTimer);
        this.wakeTimer = undefined;
      }
      for (const entry of this.automations.values()) {
        entry.scope?.dispose();
        entry.scope = undefined;
      }
      this.automations.clear();
      this.activeSchedules.clear();
    });
  }

  private async init(): Promise<void> {
    await this.sqlite.ensureTable(statesTable);
    await this.sqlite.ensureTable(kvStatesTable);
    await this.sqlite.ensureTable(schedulesTable);
    await this.sqlite.ensureTable(runsTable);

    const now = Date.now();
    const stateRows = await this.sqlite.read("SELECT * FROM automation_states");
    for (const row of stateRows) {
      const id = String(row.id);
      this.persistedStates.set(id, {
        id,
        enabled: Number(row.enabled) !== 0,
        consecutiveInterrupts: Number(row.consecutive_interrupts ?? 0),
        faultError: typeof row.fault_error === "string" ? row.fault_error : undefined,
      });
    }

    const kvRows = await this.sqlite.read("SELECT automation_id, variant_json FROM automation_kv_states");
    for (const row of kvRows) {
      this.persistedKvStates.set(String(row.automation_id), String(row.variant_json));
    }

    const schedRows = await this.sqlite.read("SELECT * FROM automation_schedules");
    for (const row of schedRows) {
      const id = String(row.id);
      this.persistedSchedules.set(id, {
        id,
        automationId: String(row.automation_id),
        lastFiredAt: typeof row.last_fired_at === "number" ? row.last_fired_at : undefined,
        nextRunAt: typeof row.next_run_at === "number" ? row.next_run_at : undefined,
      });
    }

    // Recover interrupted runs from previous process crash/restart and apply restartLimit breaker.
    const interruptedRows = await this.sqlite.read(
      "SELECT run_id, automation_id FROM automation_runs WHERE status = 'running'",
    );
    if (interruptedRows.length > 0) {
      this.sqlite.write(
        "UPDATE automation_runs SET status = 'interrupted', finished_at = ?, error = ? WHERE status = 'running'",
        now,
        "Process terminated before run completed",
      );
      const countsByAutomation = new Map<string, number>();
      for (const row of interruptedRows) {
        const aid = String(row.automation_id);
        countsByAutomation.set(aid, (countsByAutomation.get(aid) ?? 0) + 1);
      }
      for (const [aid, delta] of countsByAutomation) {
        const st = this.ensurePersistedState(aid);
        st.consecutiveInterrupts += delta;
        const limit = this.automations.get(aid)?.def.restartLimit ?? DEFAULT_RESTART_LIMIT;
        if (st.consecutiveInterrupts >= limit) {
          st.enabled = false;
          st.faultError = `Disabled after ${st.consecutiveInterrupts} consecutive interrupted runs`;
        }
        this.writePersistedState(st, now);
      }
    }

    const latestRunRows = await this.sqlite.read(`
      SELECT r.* FROM automation_runs r
      INNER JOIN (
        SELECT automation_id, MAX(started_at) AS max_started
        FROM automation_runs
        GROUP BY automation_id
      ) latest ON r.automation_id = latest.automation_id AND r.started_at = latest.max_started
    `);
    const latestRuns = new Map<string, AutomationRunInfo>();
    for (const row of latestRunRows) {
      const info = toRunInfo(row);
      latestRuns.set(info.automationId, info);
    }

    this.initialized = true;

    for (const def of this.deferredRegistrations.splice(0)) {
      this.mountAutomation(def, latestRuns.get(def.id));
    }
    for (const [id, entry] of this.automations) {
      if (!entry.lastRun && latestRuns.has(id)) {
        entry.lastRun = latestRuns.get(id);
      }
    }
    this.syncSnapshots();
    this.armWakeTimer();
  }

  register(def: AutomationDefinition): () => void {
    if (this.automations.has(def.id)) {
      throw new Error(`Automation '${def.id}' is already registered`);
    }
    if (!this.initialized) {
      this.deferredRegistrations.push(def);
    } else {
      this.mountAutomation(def);
    }
    return () => this.unmountAutomation(def.id);
  }

  registerLoadError(id: string, name: string, error: string): () => void {
    if (this.automations.has(id)) {
      this.unmountAutomation(id);
    }
    const entry: RegisteredAutomation = {
      def: { id, name, description: "Failed to load automation module" },
      loadError: error,
    };
    this.automations.set(id, entry);
    this.syncSnapshots();
    return () => this.unmountAutomation(id);
  }

  useAutomation(def: AutomationDefinition): () => void {
    const dispose = this.register(def);
    onScopeDispose(dispose);
    return dispose;
  }

  private mountAutomation(def: AutomationDefinition, lastRun?: AutomationRunInfo): void {
    if (this.disposed) return;
    const st = this.ensurePersistedState(def.id);
    if (st.consecutiveInterrupts >= (def.restartLimit ?? DEFAULT_RESTART_LIMIT) && st.enabled) {
      st.enabled = false;
      st.faultError = `Disabled after ${st.consecutiveInterrupts} consecutive interrupted runs`;
      this.writePersistedState(st, Date.now());
    }

    const entry: RegisteredAutomation = { def, lastRun };
    this.automations.set(def.id, entry);
    if (st.enabled) {
      this.activateAutomationScope(entry);
    }
    this.syncSnapshots();
    this.armWakeTimer();
  }

  private unmountAutomation(id: string): void {
    const idx = this.deferredRegistrations.findIndex((d) => d.id === id);
    if (idx !== -1) this.deferredRegistrations.splice(idx, 1);

    const entry = this.automations.get(id);
    if (!entry) return;
    entry.scope?.dispose();
    entry.scope = undefined;
    this.automations.delete(id);
    this.syncSnapshots();
    this.armWakeTimer();
  }

  private activateAutomationScope(entry: RegisteredAutomation): void {
    if (entry.scope) return;
    const scope = this.currentScope.createChild({ id: `automation:${entry.def.id}` });
    scope.provide(AutomationContextToken, createDescriptor(AutomationContextToken, entry.def.id));
    entry.scope = scope;
    entry.loadError = undefined;
    if (entry.def.setup) {
      try {
        scope.setup(() => entry.def.setup!());
      } catch (error) {
        entry.loadError = errorMessage(error);
        scope.dispose();
        entry.scope = undefined;
      }
    }
  }

  useAutomationState<T extends AutomationState>(initial: () => T): Ref<T> {
    const token = optionalInject(AutomationContextToken);
    if (!token) {
      throw new Error("useAutomationState() must be called inside an automation setup()");
    }
    const entry = this.automations.get(token.id);
    if (!entry) {
      throw new Error(`Automation '${token.id}' is not registered`);
    }
    if (entry.stateBinding) {
      throw new Error(`useAutomationState() can only be called once per automation ('${token.id}')`);
    }

    const initialInstance = initial();
    const baseClass = resolveAutomationStateBase(initialInstance);
    let current: T = initialInstance;

    const rawJson = this.persistedKvStates.get(token.id);
    if (rawJson !== undefined) {
      try {
        const parsed = JSON.parse(rawJson) as SerializedVariant;
        const restored = baseClass.deserialize(parsed);
        if (restored instanceof baseClass && !ExtensibleVariants.isFallback(restored)) {
          current = restored as T;
        }
      } catch {
        // Fallback to initial state if stored payload cannot be deserialized.
      }
    } else {
      this.persistKvState(token.id, current);
    }

    const stateRef = shallowRef<T>(current) as Ref<T>;
    entry.stateBinding = {
      ref: stateRef as Ref<AutomationState>,
      reset: () => {
        stateRef.value = initial();
      },
    };

    watch(
      stateRef,
      (next) => {
        this.persistKvState(token.id, next);
        this.syncSnapshots();
      },
      { flush: "sync" },
    );

    onScopeDispose(() => {
      if (entry.stateBinding?.ref === stateRef) {
        entry.stateBinding = undefined;
      }
    });

    return stateRef;
  }

  useCron(options: CronScheduleOptions, fn: (signal: AbortSignal) => Promise<void> | void): () => void {
    const token = optionalInject(AutomationContextToken);
    if (!token) {
      throw new Error("useCron() must be called inside an automation setup()");
    }
    const scheduleKey = `${token.id}:${options.id}`;
    if (this.activeSchedules.has(scheduleKey)) {
      throw new Error(`Schedule '${options.id}' is already registered on automation '${token.id}'`);
    }

    if ("cron" in options) {
      parseCronExpression(options.cron);
    }

    const now = Date.now();
    const persistent = options.persistent ?? false;
    const misfire: AutomationMisfirePolicy = options.misfire ?? "skip";
    const graceMs = options.misfireGraceMs ?? DEFAULT_MISFIRE_GRACE_MS;
    const stored = persistent ? this.persistedSchedules.get(scheduleKey) : undefined;

    let nextRunAt = stored?.nextRunAt;
    let shouldCatchup = false;

    if (nextRunAt !== undefined && nextRunAt <= now) {
      if (misfire === "catchup-once") {
        shouldCatchup = true;
      } else if (now - nextRunAt <= graceMs) {
        shouldCatchup = true;
      } else {
        nextRunAt = this.computeNextRun(options, now);
      }
    } else if (nextRunAt === undefined) {
      nextRunAt = this.computeNextRun(options, now);
    }

    const scheduleEntry: ActiveScheduleEntry = {
      id: scheduleKey,
      automationId: token.id,
      kind: "cron" in options ? "cron" : "every",
      options,
      fn,
      nextRunAt,
      lastFiredAt: stored?.lastFiredAt,
      running: false,
    };

    if (persistent) {
      this.savePersistedSchedule(scheduleEntry, now);
    }
    this.activeSchedules.set(scheduleKey, scheduleEntry);

    if (shouldCatchup) {
      queueMicrotask(() => {
        if (this.activeSchedules.get(scheduleKey) === scheduleEntry) {
          void this.fireSchedule(scheduleEntry, "schedule:catchup");
        }
      });
    }

    this.armWakeTimer();
    this.syncSnapshots();

    const dispose = () => {
      this.activeSchedules.delete(scheduleKey);
      this.armWakeTimer();
      this.syncSnapshots();
    };
    onScopeDispose(dispose);
    return dispose;
  }

  useAt(
    getTimestamp: () => number | undefined,
    fn: (signal: AbortSignal) => Promise<void> | void,
  ): () => void {
    const token = optionalInject(AutomationContextToken);
    if (!token) {
      throw new Error("useAt() must be called inside an automation setup()");
    }
    this.scheduleSeq += 1;
    const scheduleKey = `${token.id}:__at_${this.scheduleSeq}`;

    const scheduleEntry: ActiveScheduleEntry = {
      id: scheduleKey,
      automationId: token.id,
      kind: "at",
      fn,
      nextRunAt: undefined,
      running: false,
    };
    this.activeSchedules.set(scheduleKey, scheduleEntry);

    const stopWatch = watch(
      getTimestamp,
      (ts) => {
        if (ts === undefined || !Number.isFinite(ts)) {
          scheduleEntry.nextRunAt = undefined;
          scheduleEntry.lastHandledAt = undefined;
        } else if (ts !== scheduleEntry.lastHandledAt) {
          scheduleEntry.nextRunAt = ts;
        }
        this.armWakeTimer();
        this.syncSnapshots();
      },
      { immediate: true, flush: "sync" },
    );

    const dispose = () => {
      stopWatch();
      this.activeSchedules.delete(scheduleKey);
      this.armWakeTimer();
      this.syncSnapshots();
    };
    onScopeDispose(dispose);
    return dispose;
  }

  runAutomation(
    options: RunAutomationOptions,
    fn: (signal: AbortSignal) => Promise<void> | void,
  ): Promise<AutomationRunInfo> {
    const token = optionalInject(AutomationContextToken);
    if (!token) {
      throw new Error("runAutomation() must be called within an automation scope");
    }
    return this.executeRun(token.id, options, fn);
  }

  setEnabled(id: string, enabled: boolean): void {
    const entry = this.automations.get(id);
    if (!entry) throw new Error(`Unknown automation '${id}'`);
    const st = this.ensurePersistedState(id);
    st.enabled = enabled;
    if (enabled) {
      st.consecutiveInterrupts = 0;
      st.faultError = undefined;
      this.writePersistedState(st, Date.now());
      this.activateAutomationScope(entry);
    } else {
      this.writePersistedState(st, Date.now());
      entry.scope?.dispose();
      entry.scope = undefined;
      for (const active of this.activeRuns.values()) {
        if (active.info.automationId === id) {
          void active.job.abort("Automation disabled");
        }
      }
    }
    this.syncSnapshots();
    this.armWakeTimer();
  }

  async trigger(id: string, payload?: unknown): Promise<{ readonly runId: string }> {
    const entry = this.automations.get(id);
    if (!entry) throw new Error(`Unknown automation '${id}'`);
    if (!entry.def.run) {
      throw new Error(`Automation '${id}' does not define a top-level run() handler`);
    }
    const info = await this.executeRun(id, { source: "manual" }, (signal) =>
      entry.def.run!(signal, payload),
    );
    return { runId: info.id };
  }

  async cancelRun(runId: string): Promise<boolean> {
    const active = this.activeRuns.get(runId);
    if (!active) return false;
    await active.job.abort("Cancelled by user");
    return true;
  }

  resetState(id: string): void {
    const entry = this.automations.get(id);
    if (!entry) throw new Error(`Unknown automation '${id}'`);
    if (!entry.stateBinding) {
      throw new Error(`Automation '${id}' has no active state binding`);
    }
    entry.stateBinding.reset();
  }

  async listRuns(query?: {
    readonly automationId?: string;
    readonly status?: string;
    readonly beforeStartedAt?: number;
    readonly limit?: number;
  }): Promise<AutomationRunInfo[]> {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (query?.automationId) {
      clauses.push("automation_id = ?");
      params.push(query.automationId);
    }
    if (query?.status) {
      clauses.push("status = ?");
      params.push(query.status);
    }
    if (query?.beforeStartedAt !== undefined) {
      clauses.push("started_at < ?");
      params.push(query.beforeStartedAt);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = Math.min(Math.max(query?.limit ?? 50, 1), 200);
    const rows = await this.sqlite.read(
      `SELECT * FROM automation_runs ${where} ORDER BY started_at DESC LIMIT ?`,
      ...params,
      limit,
    );
    return rows.map(toRunInfo);
  }

  registerDirectoryReloader(fn: () => Promise<void>): () => void {
    this.directoryReloader = fn;
    return () => {
      if (this.directoryReloader === fn) this.directoryReloader = undefined;
    };
  }

  async reloadDirectory(): Promise<void> {
    await this.directoryReloader?.();
  }

  async readRunLog(runId: string, tailLines?: number): Promise<string> {
    const active = this.activeRuns.get(runId)?.info;
    let logPath = active?.logPath;
    if (!logPath) {
      const rows = await this.sqlite.read(
        "SELECT log_path FROM automation_runs WHERE run_id = ? LIMIT 1",
        runId,
      );
      const row = rows[0];
      if (!row) throw new Error(`Unknown automation run '${runId}'`);
      if (typeof row.log_path === "string") logPath = row.log_path;
    }
    if (!logPath) {
      throw new Error(`No log file recorded for run '${runId}'`);
    }
    const content = await readFile(logPath, "utf8");
    if (tailLines !== undefined && tailLines > 0) {
      const lines = content.split("\n");
      if (lines.at(-1) === "") lines.pop();
      return lines.slice(-tailLines).join("\n");
    }
    return content;
  }

  private async executeRun(
    automationId: string,
    options: RunAutomationOptions,
    fn: (signal: AbortSignal) => Promise<void> | void,
  ): Promise<AutomationRunInfo> {
    const entry = this.automations.get(automationId);
    const runId = crypto.randomUUID();
    const startedAt = Date.now();
    const logPath = this.automationsDir
      ? join(this.automationsDir, automationId, "logs", `${runId}.log`)
      : undefined;

    let logChain = Promise.resolve();
    const writeLogLine = (line: string): void => {
      if (!logPath) return;
      const stamped = `[${new Date().toISOString()}] ${line}\n`;
      logChain = logChain
        .then(async () => {
          await mkdir(dirname(logPath), { recursive: true });
          await appendFile(logPath, stamped, "utf8");
        })
        .catch(() => {});
    };

    const runningInfo: AutomationRunInfo = {
      id: runId,
      automationId,
      source: options.source,
      status: "running",
      scheduledAt: options.scheduledAt,
      startedAt,
      logPath,
      meta: options.meta,
    };

    this.sqlite.write(
      `INSERT INTO automation_runs (run_id, automation_id, source, status, scheduled_at, started_at, log_path, meta_json)
       VALUES (?, ?, ?, 'running', ?, ?, ?, ?)`,
      runId,
      automationId,
      options.source,
      options.scheduledAt ?? null,
      startedAt,
      logPath ?? null,
      options.meta ? JSON.stringify(options.meta) : null,
    );

    writeLogLine(`START automation=${automationId} run=${runId} source=${options.source}`);

    const job = new AutomationRunJob((signal) =>
      runLogContext.run((msg) => writeLogLine(msg), () => fn(signal)),
    );
    this.activeRuns.set(runId, { info: runningInfo, job });
    this.activeRunsHost.items.push(runningInfo);
    if (entry) entry.lastRun = runningInfo;
    this.syncSnapshots();

    let finalStatus: AutomationRunStatus = "success";
    let errorText: string | undefined;
    let errorDetail: string | undefined;

    try {
      this.jobs.spawn(job);
      await job.done;
    } catch (error) {
      if (job.abortSignal.aborted) {
        finalStatus = "cancelled";
      } else {
        finalStatus = "failed";
        errorText = errorMessage(error);
        errorDetail = error instanceof Error ? (error.stack ?? error.message) : String(error);
      }
    }

    const finishedAt = Date.now();
    writeLogLine(
      `END status=${finalStatus} duration=${finishedAt - startedAt}ms${errorDetail ? `\n${errorDetail}` : ""}`,
    );
    await logChain;
    const finishedInfo: AutomationRunInfo = {
      ...runningInfo,
      status: finalStatus,
      finishedAt,
      error: errorText,
    };

    this.activeRuns.delete(runId);
    const activeIdx = this.activeRunsHost.items.findIndex((r) => r.id === runId);
    if (activeIdx !== -1) this.activeRunsHost.items.splice(activeIdx, 1);

    this.sqlite.write(
      `UPDATE automation_runs SET status = ?, finished_at = ?, error = ? WHERE run_id = ?`,
      finalStatus,
      finishedAt,
      errorText ?? null,
      runId,
    );

    // Clear consecutive crash-loop interrupts once a run settles cleanly.
    const st = this.persistedStates.get(automationId);
    if (st && st.consecutiveInterrupts > 0 && finalStatus === "success") {
      st.consecutiveInterrupts = 0;
      this.writePersistedState(st, finishedAt);
    }

    if (entry) entry.lastRun = finishedInfo;
    this.syncSnapshots();
    return finishedInfo;
  }

  private computeNextRun(options: CronScheduleOptions, afterMs: number): number {
    if ("cron" in options) {
      return nextCronAt(options.cron, afterMs, options.timezone);
    }
    return afterMs + Math.max(1, options.everyMs);
  }

  private async fireSchedule(schedule: ActiveScheduleEntry, sourceOverride?: string): Promise<void> {
    if (schedule.running) return;
    schedule.running = true;
    const scheduledAt = schedule.nextRunAt;
    const now = Date.now();

    if (schedule.kind === "at") {
      schedule.lastHandledAt = scheduledAt;
      schedule.nextRunAt = undefined;
    } else if (schedule.options) {
      const isAfterFinish = "everyMs" in schedule.options && schedule.options.mode === "after-finish";
      schedule.lastFiredAt = now;
      if (!isAfterFinish) {
        schedule.nextRunAt = this.computeNextRun(schedule.options, now);
      } else {
        schedule.nextRunAt = undefined;
      }
      if (schedule.options.persistent) {
        this.savePersistedSchedule(schedule, now);
      }
    }

    this.armWakeTimer();
    this.syncSnapshots();

    const source = sourceOverride ?? (schedule.kind === "at" ? "at" : `cron:${schedule.options!.id}`);
    try {
      await this.executeRun(schedule.automationId, { source, scheduledAt }, schedule.fn);
    } finally {
      schedule.running = false;
      if (
        schedule.options &&
        "everyMs" in schedule.options &&
        schedule.options.mode === "after-finish" &&
        this.activeSchedules.has(schedule.id)
      ) {
        const doneAt = Date.now();
        schedule.nextRunAt = doneAt + Math.max(1, schedule.options.everyMs);
        if (schedule.options.persistent) {
          this.savePersistedSchedule(schedule, doneAt);
        }
        this.armWakeTimer();
        this.syncSnapshots();
      }
    }
  }

  private armWakeTimer(): void {
    if (this.wakeTimer !== undefined) {
      clearTimeout(this.wakeTimer);
      this.wakeTimer = undefined;
    }
    if (this.disposed || !this.initialized) return;

    let earliest: number | undefined;
    for (const schedule of this.activeSchedules.values()) {
      if (schedule.running || schedule.nextRunAt === undefined) continue;
      if (earliest === undefined || schedule.nextRunAt < earliest) {
        earliest = schedule.nextRunAt;
      }
    }
    if (earliest === undefined) return;

    const delay = Math.min(Math.max(0, earliest - Date.now()), MAX_WAKE_SLICE_MS);
    this.wakeTimer = setTimeout(() => {
      this.wakeTimer = undefined;
      this.tickSchedules();
    }, delay);
  }

  private tickSchedules(): void {
    const now = Date.now();
    for (const schedule of [...this.activeSchedules.values()]) {
      if (!schedule.running && schedule.nextRunAt !== undefined && schedule.nextRunAt <= now) {
        void this.fireSchedule(schedule);
      }
    }
    this.armWakeTimer();
  }

  private ensurePersistedState(id: string): PersistedStateRow {
    let row = this.persistedStates.get(id);
    if (!row) {
      row = { id, enabled: true, consecutiveInterrupts: 0 };
      this.persistedStates.set(id, row);
      this.writePersistedState(row, Date.now());
    }
    return row;
  }

  private writePersistedState(row: PersistedStateRow, now: number): void {
    this.sqlite.write(
      `INSERT INTO automation_states (id, enabled, consecutive_interrupts, fault_error, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         enabled = excluded.enabled,
         consecutive_interrupts = excluded.consecutive_interrupts,
         fault_error = excluded.fault_error,
         updated_at = excluded.updated_at`,
      row.id,
      row.enabled ? 1 : 0,
      row.consecutiveInterrupts,
      row.faultError ?? null,
      now,
    );
  }

  private persistKvState(automationId: string, state: AutomationState): void {
    const json = JSON.stringify(ExtensibleVariants.serialize(state));
    this.persistedKvStates.set(automationId, json);
    this.sqlite.write(
      `INSERT INTO automation_kv_states (automation_id, variant_json, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(automation_id) DO UPDATE SET
         variant_json = excluded.variant_json,
         updated_at = excluded.updated_at`,
      automationId,
      json,
      Date.now(),
    );
  }

  private savePersistedSchedule(schedule: ActiveScheduleEntry, now: number): void {
    const row: PersistedScheduleRow = {
      id: schedule.id,
      automationId: schedule.automationId,
      lastFiredAt: schedule.lastFiredAt,
      nextRunAt: schedule.nextRunAt,
    };
    this.persistedSchedules.set(schedule.id, row);
    this.sqlite.write(
      `INSERT INTO automation_schedules (id, automation_id, last_fired_at, next_run_at, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         last_fired_at = excluded.last_fired_at,
         next_run_at = excluded.next_run_at,
         updated_at = excluded.updated_at`,
      row.id,
      row.automationId,
      row.lastFiredAt ?? null,
      row.nextRunAt ?? null,
      now,
    );
  }

  private syncSnapshots(): void {
    const nextItems: AutomationSnapshot[] = [];
    for (const [id, entry] of this.automations) {
      const st = this.persistedStates.get(id);
      const enabled = st?.enabled ?? true;
      let status: AutomationHealthStatus = "active";
      let error: string | undefined;
      if (entry.loadError) {
        status = "load_error";
        error = entry.loadError;
      } else if (st?.faultError && !enabled) {
        status = "faulted";
        error = st.faultError;
      } else if (!enabled) {
        status = "disabled";
      }

      let nextWakeAt: number | undefined;
      for (const s of this.activeSchedules.values()) {
        if (s.automationId !== id || s.nextRunAt === undefined) continue;
        if (nextWakeAt === undefined || s.nextRunAt < nextWakeAt) {
          nextWakeAt = s.nextRunAt;
        }
      }

      let activeRunCount = 0;
      for (const active of this.activeRuns.values()) {
        if (active.info.automationId === id) activeRunCount += 1;
      }

      const stateInstance = entry.stateBinding?.ref.value;
      nextItems.push({
        id,
        name: entry.def.name,
        description: entry.def.description,
        status,
        enabled,
        hasRunHandler: typeof entry.def.run === "function",
        hasState: entry.stateBinding !== undefined,
        stateLabel: stateInstance?.label,
        stateData: stateInstance ? serializeAutomationStateData(stateInstance) : undefined,
        nextWakeAt,
        activeRunCount,
        consecutiveInterrupts: st?.consecutiveInterrupts ?? 0,
        error,
        lastRun: entry.lastRun,
      });
    }
    this.itemsHost.items.splice(0, this.itemsHost.items.length, ...nextItems);
  }
}
