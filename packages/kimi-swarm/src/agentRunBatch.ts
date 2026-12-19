import { isRateLimitError, type KimiSubagentId, type KimiSubagentUsage } from "@harness/kimi-subagent";
import type { ToolCallId } from "@harness/llm";

export const INITIAL_LAUNCH_LIMIT = 5;
export const INITIAL_LAUNCH_INTERVAL_MS = 700;
const RATE_LIMIT_RETRY_BASE_MS = 3_000;
const RATE_LIMIT_RETRY_FACTOR = 2;
const RATE_LIMIT_CAPACITY_SHRINK_INTERVAL_MS = 2_000;
const RATE_LIMIT_CAPACITY_RECOVERY_INTERVAL_MS = 3 * 60 * 1000;
const RATE_LIMIT_SUSPENDED_REASON = "Provider rate limit; subagent requeued for retry.";
const MEMBER_STOPPED_MESSAGE = "The user stopped this subagent.";

export const AGENT_SWARM_MAX_CONCURRENCY_ENV = "KIMI_CODE_AGENT_SWARM_MAX_CONCURRENCY";

export interface QueuedSwarmTask<T = unknown> {
  readonly data: T;
  readonly kind: "spawn" | "resume";
  readonly profileName: string;
  readonly prompt: string;
  readonly description: string;
  readonly parentToolCallId: ToolCallId;
  readonly swarmIndex: number;
  readonly swarmItem?: string;
  readonly resumeAgentId?: KimiSubagentId;
  readonly model?: string;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface SwarmBatchAttemptHandle {
  readonly agentId: KimiSubagentId;
  readonly profileName: string;
  readonly model?: string;
  readonly thinkingEffort?: string;
  readonly completion: Promise<{
    readonly status: "completed" | "failed" | "aborted" | "backgrounded";
    readonly result: string;
    readonly error?: string;
    readonly usage?: KimiSubagentUsage;
    readonly stopReason?: string;
  }>;
}

export interface SwarmBatchRunResult<T = unknown> {
  readonly task: QueuedSwarmTask<T>;
  readonly agentId?: KimiSubagentId;
  readonly status: "completed" | "failed" | "aborted";
  readonly state?: "started" | "not_started";
  readonly result?: string;
  readonly stopReason?: string;
  readonly error?: string;
  readonly usage?: KimiSubagentUsage;
}

export interface SwarmBatchLauncher<T = unknown> {
  spawn(task: QueuedSwarmTask<T>, signal: AbortSignal, onReady?: () => void): Promise<SwarmBatchAttemptHandle>;
  resume(agentId: KimiSubagentId, task: QueuedSwarmTask<T>, signal: AbortSignal, onReady?: () => void): Promise<SwarmBatchAttemptHandle>;
  retry(agentId: KimiSubagentId, task: QueuedSwarmTask<T>, signal: AbortSignal, onReady?: () => void): Promise<SwarmBatchAttemptHandle>;
  suspended?(event: { readonly task: QueuedSwarmTask<T>; readonly agentId: KimiSubagentId; readonly reason: string }): void;
  abandoned?(event: {
    readonly task: QueuedSwarmTask<T>;
    readonly agentId: KimiSubagentId;
    readonly outcome: "cancelled" | "failed";
    readonly error?: string;
  }): void;
}

export interface AgentRunBatchOptions<T = unknown> {
  readonly maxConcurrency?: number;
  readonly signal?: AbortSignal;
  readonly onStarted?: (task: QueuedSwarmTask<T>, handle: SwarmBatchAttemptHandle) => void;
  readonly onSettled?: (result: SwarmBatchRunResult<T>) => void;
}

interface TaskState<T> {
  readonly index: number;
  readonly task: QueuedSwarmTask<T>;
  agentId?: KimiSubagentId;
  retryAgentId?: KimiSubagentId;
  retryCount: number;
  retryReadyAt: number;
  started: boolean;
}

interface ActiveAttempt<T> {
  readonly state: TaskState<T>;
  readonly controller: AbortController;
  cleanup: () => void;
  ready: boolean;
}

type AttemptOutcome<T> =
  | SwarmBatchRunResult<T>
  | { readonly type: "rate_limited"; readonly agentId: KimiSubagentId; readonly error: string };

export function resolveSwarmMaxConcurrency(): number | undefined {
  const raw = process.env[AGENT_SWARM_MAX_CONCURRENCY_ENV];
  if (raw === undefined) return undefined;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : undefined;
}

/** Matches Kimi Code AgentRunBatch: initial wave of 5 concurrent runs + 700ms staggered launch + adaptive rate-limit backoff retries. */
export class AgentRunBatch<T> {
  private readonly states: Array<TaskState<T>>;
  private readonly pending: Array<TaskState<T>>;
  private readonly results: Array<SwarmBatchRunResult<T> | undefined>;
  private readonly active = new Set<ActiveAttempt<T>>();
  private readonly controller = new AbortController();
  private readonly batchSignal: AbortSignal | undefined;
  private readonly pendingStopUnlinks: Array<() => void> = [];
  private readonly maxConcurrency: number | undefined;

  private normalLaunchCount = 0;
  private normalLaunchTimer: ReturnType<typeof setTimeout> | undefined;
  private rateLimitLaunchTimer: ReturnType<typeof setTimeout> | undefined;
  private resolve: ((results: Array<SwarmBatchRunResult<T>>) => void) | undefined;
  private reject: ((error: unknown) => void) | undefined;
  private finished = false;
  private started = false;
  private rateLimitMode = false;
  private startedSuccessCount = 0;
  private rateLimitCapacity = 1;
  private lastRateLimitAt: number | undefined;
  private lastCapacityShrinkAt: number | undefined;
  private lastCapacityRecoveryAt: number | undefined;
  private globalRetryIntervalMs = RATE_LIMIT_RETRY_BASE_MS;
  private nextRateLimitLaunchAt = 0;
  private readonly launcher: SwarmBatchLauncher<T>;
  private readonly options: AgentRunBatchOptions<T>;

  constructor(
    launcher: SwarmBatchLauncher<T>,
    tasks: readonly QueuedSwarmTask<T>[],
    options: AgentRunBatchOptions<T> = {},
  ) {
    this.launcher = launcher;
    this.options = options;
    this.maxConcurrency = options.maxConcurrency ?? resolveSwarmMaxConcurrency();
    this.states = tasks.map((task, index) => ({
      index,
      task,
      retryCount: 0,
      retryReadyAt: 0,
      started: false,
    }));
    this.pending = [...this.states];
    this.results = Array.from({ length: tasks.length });
    this.batchSignal = options.signal;
  }

  private readonly onBatchAbort = (): void => {
    this.controller.abort(this.batchSignal?.reason);
    const reason = this.batchSignal?.reason;
    if (isUserStop(reason)) {
      this.finishWithUserCancellation();
    } else {
      this.fail(reason ?? new Error("Aborted"));
    }
  };

  run(): Promise<Array<SwarmBatchRunResult<T>>> {
    if (this.started) {
      throw new Error("AgentRunBatch.run() can only be called once.");
    }
    this.started = true;

    return new Promise((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;

      if (this.states.length === 0) {
        this.finish([]);
        return;
      }

      if (this.batchSignal?.aborted === true) {
        this.onBatchAbort();
        return;
      }

      this.batchSignal?.addEventListener("abort", this.onBatchAbort, { once: true });
      for (const state of this.states) this.watchPendingStop(state);
      this.schedule();
    });
  }

  private schedule(): void {
    if (this.finished || this.finishIfComplete() || this.controller.signal.aborted) return;
    if (this.rateLimitMode) {
      this.scheduleRateLimitLaunch();
    } else {
      this.scheduleNormalLaunch();
    }
  }

  private scheduleNormalLaunch(): void {
    while (
      this.normalLaunchCount < INITIAL_LAUNCH_LIMIT &&
      this.pending.length > 0 &&
      !this.rateLimitMode &&
      !this.isAtConcurrencyLimit()
    ) {
      this.startAttempt(this.pending.shift()!);
      this.normalLaunchCount += 1;
    }

    if (
      this.pending.length === 0 ||
      this.rateLimitMode ||
      this.normalLaunchTimer !== undefined ||
      this.isAtConcurrencyLimit()
    ) {
      return;
    }

    this.normalLaunchTimer = setTimeout(() => {
      this.normalLaunchTimer = undefined;
      if (this.finished || this.rateLimitMode || this.pending.length === 0) return;
      if (this.isAtConcurrencyLimit()) return;
      this.startAttempt(this.pending.shift()!);
      this.normalLaunchCount += 1;
      this.schedule();
    }, INITIAL_LAUNCH_INTERVAL_MS);
  }

  private isAtConcurrencyLimit(): boolean {
    return this.maxConcurrency !== undefined && this.active.size >= this.maxConcurrency;
  }

  private scheduleRateLimitLaunch(): void {
    if (this.rateLimitLaunchTimer !== undefined) {
      clearTimeout(this.rateLimitLaunchTimer);
      this.rateLimitLaunchTimer = undefined;
    }
    if (this.pending.length === 0) return;

    const now = Date.now();
    this.recoverRateLimitCapacity(now);
    if (this.active.size >= this.rateLimitCapacity) {
      this.scheduleRateLimitWakeup(this.nextRateLimitCapacityRecoveryAt(), now);
      return;
    }

    const nextAllowedAt = Math.max(this.nextRateLimitLaunchAt, this.nextPendingReadyAt());
    const nextWakeupAt = Math.min(nextAllowedAt, this.nextRateLimitCapacityRecoveryAt());
    if (nextWakeupAt > now) {
      this.scheduleRateLimitWakeup(nextWakeupAt, now);
      return;
    }

    const pendingIndex = this.pending.findIndex((state) => state.retryReadyAt <= now);
    if (pendingIndex === -1) return;

    const [state] = this.pending.splice(pendingIndex, 1);
    this.startAttempt(state!);
    this.nextRateLimitLaunchAt = now + this.globalRetryIntervalMs;
    this.scheduleNextRateLimitWakeup(now);
  }

  private startAttempt(state: TaskState<T>): void {
    if (this.finished || this.controller.signal.aborted) return;
    const attempt: ActiveAttempt<T> = {
      state,
      controller: new AbortController(),
      cleanup: () => {},
      ready: false,
    };
    const onParentAbort = () => attempt.controller.abort(this.controller.signal.reason);
    this.controller.signal.addEventListener("abort", onParentAbort, { once: true });
    const taskSignal = state.task.signal;
    const onTaskAbort = () => attempt.controller.abort(taskSignal?.reason);
    if (taskSignal && taskSignal !== this.batchSignal) {
      if (taskSignal.aborted) attempt.controller.abort(taskSignal.reason);
      else taskSignal.addEventListener("abort", onTaskAbort, { once: true });
    }
    attempt.cleanup = () => {
      this.controller.signal.removeEventListener("abort", onParentAbort);
      taskSignal?.removeEventListener("abort", onTaskAbort);
    };
    this.active.add(attempt);

    void this.runAttempt(attempt).then(
      (outcome) => this.handleAttemptOutcome(attempt, outcome),
      (error) => this.handleAttemptError(attempt, error),
    );
  }

  private async runAttempt(attempt: ActiveAttempt<T>): Promise<AttemptOutcome<T>> {
    const task = attempt.state.task;
    const onReady = () => this.markAttemptReady(attempt);
    let handle: SwarmBatchAttemptHandle;
    try {
      attempt.controller.signal.throwIfAborted();
      if (attempt.state.retryAgentId !== undefined) {
        handle = await this.launcher.retry(attempt.state.retryAgentId, task, attempt.controller.signal, onReady);
      } else if (task.kind === "resume" && task.resumeAgentId) {
        handle = await this.launcher.resume(task.resumeAgentId, task, attempt.controller.signal, onReady);
      } else {
        handle = await this.launcher.spawn(task, attempt.controller.signal, onReady);
      }
    } catch (error) {
      return this.failedAttemptOutcome(attempt, error);
    }

    attempt.state.agentId = handle.agentId;
    this.options.onStarted?.(task, handle);

    const completion = await handle.completion;
    if (completion.status === "completed") {
      return {
        task,
        agentId: handle.agentId,
        status: "completed",
        state: "started",
        result: completion.result,
        usage: completion.usage,
        stopReason: completion.stopReason === "repeat_breaker" ? "repeat_breaker" : undefined,
      };
    }

    if (completion.error && isRateLimitError(completion.error)) {
      return {
        type: "rate_limited",
        agentId: handle.agentId,
        error: completion.error,
      };
    }

    return {
      task,
      agentId: handle.agentId,
      status: completion.status === "aborted" ? "aborted" : "failed",
      state: "started",
      error: completion.error ?? "Subagent failed",
      stopReason: completion.stopReason,
      usage: completion.usage,
    };
  }

  private markAttemptReady(attempt: ActiveAttempt<T>): void {
    if (this.finished || attempt.ready || !this.active.has(attempt)) return;
    attempt.ready = true;
    attempt.state.started = true;
    if (!this.rateLimitMode) {
      this.startedSuccessCount += 1;
      return;
    }
    this.globalRetryIntervalMs = RATE_LIMIT_RETRY_BASE_MS;
    this.nextRateLimitLaunchAt = Date.now() + this.globalRetryIntervalMs;
    this.schedule();
  }

  private failedAttemptOutcome(attempt: ActiveAttempt<T>, error: unknown): SwarmBatchRunResult<T> {
    const status =
      isUserStop(error) ||
      (attempt.controller.signal.aborted && isUserStop(attempt.controller.signal.reason))
        ? "aborted"
        : "failed";
    return {
      task: attempt.state.task,
      agentId: attempt.state.agentId,
      status,
      state: attempt.state.agentId === undefined ? "not_started" : "started",
      error: error instanceof Error ? error.message : String(error),
    };
  }

  private handleAttemptOutcome(attempt: ActiveAttempt<T>, outcome: AttemptOutcome<T>): void {
    if (!this.releaseAttempt(attempt) || this.finished) return;

    if ("status" in outcome) {
      this.record(attempt.state.index, outcome);
    } else if (this.isOnlyUnfinishedTask(attempt.state)) {
      this.launcher.abandoned?.({
        task: attempt.state.task,
        agentId: outcome.agentId,
        outcome: "failed",
        error: outcome.error,
      });
      this.record(attempt.state.index, {
        task: attempt.state.task,
        agentId: outcome.agentId,
        status: "failed",
        state: "started",
        error: outcome.error,
      });
    } else {
      this.requeueRateLimited(attempt, outcome.agentId);
    }
    this.schedule();
  }

  private handleAttemptError(attempt: ActiveAttempt<T>, error: unknown): void {
    if (!this.releaseAttempt(attempt) || this.finished) return;
    this.record(attempt.state.index, {
      task: attempt.state.task,
      agentId: attempt.state.agentId,
      status: "failed",
      state: attempt.state.agentId === undefined ? "not_started" : "started",
      error: error instanceof Error ? error.message : String(error),
    });
    this.schedule();
  }

  private record(index: number, result: SwarmBatchRunResult<T>): void {
    this.results[index] = result;
    this.options.onSettled?.(result);
  }

  private watchPendingStop(state: TaskState<T>): void {
    const signal = state.task.signal;
    if (signal === undefined || signal === this.batchSignal) return;
    const stop = () => this.stopPending(state);
    if (signal.aborted) {
      stop();
      return;
    }
    signal.addEventListener("abort", stop, { once: true });
    this.pendingStopUnlinks.push(() => signal.removeEventListener("abort", stop));
  }

  private stopPending(state: TaskState<T>): void {
    if (this.finished || this.batchSignal?.aborted === true) return;
    const index = this.pending.indexOf(state);
    if (index === -1) return;
    this.pending.splice(index, 1);
    if (state.agentId !== undefined) {
      this.launcher.abandoned?.({ task: state.task, agentId: state.agentId, outcome: "cancelled" });
    }
    const reason = state.task.signal?.reason;
    const stoppedByUser = isUserStop(reason);
    this.record(state.index, {
      task: state.task,
      agentId: state.agentId,
      status: stoppedByUser ? "aborted" : "failed",
      state: state.started || state.agentId !== undefined ? "started" : "not_started",
      error: stoppedByUser
        ? MEMBER_STOPPED_MESSAGE
        : reason instanceof Error
          ? reason.message
          : String(reason),
    });
    this.schedule();
  }

  private releaseAttempt(attempt: ActiveAttempt<T>): boolean {
    if (!this.active.delete(attempt)) return false;
    attempt.cleanup();
    return true;
  }

  private requeueRateLimited(attempt: ActiveAttempt<T>, agentId: KimiSubagentId): void {
    const state = attempt.state;
    state.agentId = agentId;
    state.retryAgentId = agentId;
    this.launcher.suspended?.({
      task: state.task,
      agentId,
      reason: RATE_LIMIT_SUSPENDED_REASON,
    });

    const now = Date.now();
    this.lastRateLimitAt = now;
    state.retryCount += 1;
    const retryDelay = RATE_LIMIT_RETRY_BASE_MS * (RATE_LIMIT_RETRY_FACTOR ** Math.max(0, state.retryCount - 1));
    state.retryReadyAt = now + retryDelay;
    this.pending.unshift(state);
    this.enterRateLimitMode(now);
    this.globalRetryIntervalMs = Math.max(this.globalRetryIntervalMs, retryDelay);
    this.nextRateLimitLaunchAt = Math.max(this.nextRateLimitLaunchAt, now + RATE_LIMIT_RETRY_BASE_MS);
  }

  private enterRateLimitMode(now: number): void {
    if (!this.rateLimitMode) {
      this.rateLimitMode = true;
      if (this.normalLaunchTimer !== undefined) {
        clearTimeout(this.normalLaunchTimer);
        this.normalLaunchTimer = undefined;
      }
      this.rateLimitCapacity = Math.max(1, this.startedSuccessCount);
      this.nextRateLimitLaunchAt = Math.max(this.nextRateLimitLaunchAt, now + RATE_LIMIT_RETRY_BASE_MS);
      this.shrinkRateLimitCapacity(now, true);
      return;
    }
    this.shrinkRateLimitCapacity(now, false);
  }

  private shrinkRateLimitCapacity(now: number, force: boolean): void {
    if (
      !force &&
      this.lastCapacityShrinkAt !== undefined &&
      now - this.lastCapacityShrinkAt < RATE_LIMIT_CAPACITY_SHRINK_INTERVAL_MS
    ) {
      return;
    }
    this.lastCapacityShrinkAt = now;
    this.lastCapacityRecoveryAt = now;
    this.rateLimitCapacity = Math.max(1, Math.floor(this.rateLimitCapacity / 2));
  }

  private recoverRateLimitCapacity(now: number): void {
    const anchor = this.lastCapacityRecoveryAt ?? this.lastRateLimitAt;
    if (anchor === undefined || now - anchor < RATE_LIMIT_CAPACITY_RECOVERY_INTERVAL_MS) return;
    const steps = Math.floor((now - anchor) / RATE_LIMIT_CAPACITY_RECOVERY_INTERVAL_MS);
    if (steps <= 0) return;
    this.rateLimitCapacity += steps;
    this.lastCapacityRecoveryAt = anchor + steps * RATE_LIMIT_CAPACITY_RECOVERY_INTERVAL_MS;
  }

  private nextPendingReadyAt(): number {
    return this.pending.reduce(
      (min, state) => Math.min(min, state.retryReadyAt),
      Number.POSITIVE_INFINITY,
    );
  }

  private nextRateLimitCapacityRecoveryAt(): number {
    const anchor = this.lastCapacityRecoveryAt ?? this.lastRateLimitAt;
    return anchor === undefined
      ? Number.POSITIVE_INFINITY
      : anchor + RATE_LIMIT_CAPACITY_RECOVERY_INTERVAL_MS;
  }

  private scheduleNextRateLimitWakeup(now: number): void {
    if (this.pending.length === 0) return;
    if (this.active.size >= this.rateLimitCapacity) {
      this.scheduleRateLimitWakeup(this.nextRateLimitCapacityRecoveryAt(), now);
      return;
    }
    const nextWakeupAt = Math.min(
      Math.max(this.nextRateLimitLaunchAt, this.nextPendingReadyAt()),
      this.nextRateLimitCapacityRecoveryAt(),
    );
    this.scheduleRateLimitWakeup(nextWakeupAt, now);
  }

  private scheduleRateLimitWakeup(at: number, now: number): void {
    if (!Number.isFinite(at)) return;
    const delay = Math.max(0, at - now);
    this.rateLimitLaunchTimer = setTimeout(() => {
      this.rateLimitLaunchTimer = undefined;
      this.schedule();
    }, delay);
  }

  private isOnlyUnfinishedTask(current: TaskState<T>): boolean {
    return this.results.every((result, index) => index === current.index || result !== undefined);
  }

  private finishIfComplete(): boolean {
    if (this.pending.length > 0 || this.active.size > 0) return false;
    this.finish(this.results.map((r) => r!));
    return true;
  }

  private abandonSuspended(): void {
    for (const state of this.pending) {
      if (state.agentId === undefined) continue;
      this.launcher.abandoned?.({ task: state.task, agentId: state.agentId, outcome: "cancelled" });
    }
    for (const attempt of this.active) {
      if (attempt.ready || attempt.state.agentId === undefined) continue;
      this.launcher.abandoned?.({
        task: attempt.state.task,
        agentId: attempt.state.agentId,
        outcome: "cancelled",
      });
    }
  }

  private settleRemaining(
    status: "aborted" | "failed",
    errorMessage: string,
    abortReason: unknown,
  ): void {
    for (const attempt of this.active) {
      attempt.controller.abort(abortReason);
      attempt.cleanup();
      if (this.results[attempt.state.index] === undefined) {
        this.record(attempt.state.index, {
          task: attempt.state.task,
          agentId: attempt.state.agentId,
          status,
          state: attempt.state.started || attempt.state.agentId !== undefined ? "started" : "not_started",
          error: errorMessage,
        });
      }
    }
    this.active.clear();
    while (this.pending.length > 0) {
      const state = this.pending.shift()!;
      if (this.results[state.index] === undefined) {
        this.record(state.index, {
          task: state.task,
          agentId: state.agentId,
          status,
          state: state.started || state.agentId !== undefined ? "started" : "not_started",
          error: errorMessage,
        });
      }
    }
  }

  private finishWithUserCancellation(): void {
    if (this.finished) return;
    this.abandonSuspended();
    this.settleRemaining("aborted", MEMBER_STOPPED_MESSAGE, this.batchSignal?.reason);
    this.finish(this.results.map((r) => r!));
  }

  private finish(results: Array<SwarmBatchRunResult<T>>): void {
    if (this.finished) return;
    this.finished = true;
    this.cleanupTimers();
    this.resolve?.(results);
  }

  private fail(error: unknown): void {
    if (this.finished) return;
    this.abandonSuspended();
    const message = error instanceof Error ? error.message : String(error);
    this.settleRemaining("failed", message, error);
    this.finished = true;
    this.cleanupTimers();
    this.reject?.(error);
  }

  private cleanupTimers(): void {
    if (this.normalLaunchTimer !== undefined) {
      clearTimeout(this.normalLaunchTimer);
      this.normalLaunchTimer = undefined;
    }
    if (this.rateLimitLaunchTimer !== undefined) {
      clearTimeout(this.rateLimitLaunchTimer);
      this.rateLimitLaunchTimer = undefined;
    }
    this.batchSignal?.removeEventListener("abort", this.onBatchAbort);
    for (const unlink of this.pendingStopUnlinks) unlink();
    this.pendingStopUnlinks.length = 0;
  }
}

function isUserStop(reason: unknown): boolean {
  if (reason === undefined) return false;
  const text = reason instanceof Error ? reason.message : String(reason);
  return /user|abort|cancel|stop/i.test(text);
}
