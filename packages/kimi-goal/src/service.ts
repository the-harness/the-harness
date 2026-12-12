import { sessionPresetIdField } from "@harness/agent-preset";
import type { AgentPresetId } from "@harness/agent-preset/types";
import { brand } from "@harness/brand";
import { ChatControlService } from "@harness/chat-control";
import { BatchMeta, Context, type ContextBatch } from "@harness/context";
import { CurrentScope, inject, onServiceInit, optionalInject } from "@harness/di";
import { TextBlock, UserMessage } from "@harness/llm";
import { SessionDigestService, SessionDigestStore } from "@harness/session-digest";
import type { SessionId } from "@harness/session-manager/types";
import { SqliteService } from "@harness/sqlite";
import { SyncedValueHost } from "@harness/state-sync";
import { onScopeDispose, watch } from "reactivity";
import { z } from "zod";
import {
  buildGoalContinuationPrompt,
  buildGoalReminder,
  isNearingGoalBudget,
} from "./prompts.ts";
import {
  GoalSlashCommand,
  type CreateGoalInput,
  GoalBudget,
  GoalSnapshot,
  GoalStatus,
  UpdateGoalBudgetInput,
} from "./types.ts";

const MAX_OBJECTIVE_LENGTH = 4000;
const MAX_TIMEOUT_MS = 2_147_483_647;

interface KimiGoalStateRow {
  readonly goal_id: string;
  readonly objective: string;
  readonly completion_criterion: string | null;
  readonly status: GoalStatus;
  readonly turns_used: number;
  readonly tokens_used: number;
  readonly wall_clock_ms: number;
  readonly turn_budget: number | null;
  readonly token_budget: number | null;
  readonly wall_clock_budget_ms: number | null;
  readonly terminal_reason: string | null;
  readonly last_error: string | null;
  readonly created_at: number;
  readonly updated_at: number;
}

export const KimiGoalStateIdField = BatchMeta.defineField(
  "kimi:goal:state-id",
  z.string().nullable(),
);

interface InternalGoalState {
  goalId: string;
  objective: string;
  completionCriterion?: string;
  status: GoalStatus;
  turnsUsed: number;
  tokensUsed: number;
  wallClockMs: number;
  activeSinceMs: number | null;
  budget: GoalBudget;
  terminalReason?: string;
  lastError?: string;
  createdAt: number;
  updatedAt: number;
}

interface ReminderDisclosure {
  readonly goalId: string;
  readonly status: GoalStatus;
  readonly objective: string;
  readonly completionCriterion?: string;
  readonly budgetBand: "within" | "nearing";
  readonly waitForEnabled: boolean;
}

export class KimiGoalService {
  readonly sessionId = brand<SessionId>(
    optionalInject(SessionDigestService)?.id ?? inject(CurrentScope).id,
  );
  readonly goalHost = new SyncedValueHost<GoalSnapshot | null>(null);

  private readonly context = optionalInject(Context);
  private readonly sqlite = optionalInject(SqliteService);
  private readonly chatControl = optionalInject(ChatControlService);
  private readonly digestStore = optionalInject(SessionDigestStore);

  private state: InternalGoalState | null = null;
  private currentStateId: string | null = null;
  private deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  private turnReminderInjected = false;
  private lastDisclosure: ReminderDisclosure | undefined;
  private lastHistoryCount = 0;
  private currentTurnGoalId: string | null = null;
  private disposed = false;

  constructor() {
    onServiceInit(async () => {
      await this.loadPersistedGoal();
    });

    const stopPresetWatch = watch(
      () => this.digestStore?.digests.get(this.sessionId)?.get(sessionPresetIdField),
      (presetId) => {
        if (
          presetId !== undefined &&
          presetId !== brand<AgentPresetId>("kimi-coding-agent") &&
          this.state?.status === "active"
        ) {
          this.pauseGoal("Paused after switching agent preset");
        }
      },
    );
    onScopeDispose(stopPresetWatch);

    onScopeDispose(() => {
      this.disposed = true;
      this.clearDeadlineTimer();
    });
  }

  recordBatchMeta(batch: ContextBatch): void {
    batch.meta.set(KimiGoalStateIdField, this.currentStateId);
  }

  get goal(): GoalSnapshot | null {
    return this.goalHost.value;
  }

  createGoal(input: CreateGoalInput & { readonly replace?: boolean }): GoalSnapshot {
    const objective = input.objective.trim().slice(0, MAX_OBJECTIVE_LENGTH);
    if (objective.length === 0) {
      throw new Error("Goal objective cannot be empty.");
    }
    if (
      this.state &&
      this.state.status !== "complete" &&
      this.state.status !== "cancelled" &&
      !input.replace
    ) {
      throw new Error(
        `A goal is already ${this.state.status}. Cancel or complete it first, or pass replace=true.`,
      );
    }

    const now = Date.now();
    this.clearDeadlineTimer();
    this.state = {
      goalId: crypto.randomUUID(),
      objective,
      completionCriterion: input.completionCriterion?.trim().slice(0, MAX_OBJECTIVE_LENGTH) || undefined,
      status: "active",
      turnsUsed: 0,
      tokensUsed: 0,
      wallClockMs: 0,
      activeSinceMs: now,
      budget: {
        turnBudget: input.turnBudget ?? null,
        tokenBudget: input.tokenBudget ?? null,
        wallClockBudgetMs: input.wallClockBudgetMs ?? null,
      },
      createdAt: now,
      updatedAt: now,
    };
    this.lastDisclosure = undefined;
    this.syncAndPersist();
    this.scheduleDeadline();
    return this.goalHost.value!;
  }

  pauseGoal(reason = "Paused by user"): GoalSnapshot | null {
    if (!this.state || this.state.status !== "active") return this.goal;
    this.settleActiveWallClock();
    this.clearDeadlineTimer();
    this.state.status = "paused";
    this.state.terminalReason = reason;
    this.state.updatedAt = Date.now();
    this.syncAndPersist();
    return this.goal;
  }

  resumeGoal(options?: { readonly triggerTurn?: boolean }): GoalSnapshot | null {
    if (!this.state) return null;
    if (this.state.status !== "paused" && this.state.status !== "blocked") {
      return this.goal;
    }
    this.state.status = "active";
    this.state.activeSinceMs = Date.now();
    this.state.terminalReason = undefined;
    this.state.lastError = undefined;
    this.state.updatedAt = Date.now();
    this.syncAndPersist();
    this.scheduleDeadline();

    if (options?.triggerTurn) {
      this.triggerContinuationTurn();
    }
    return this.goal;
  }

  markComplete(reason?: string): GoalSnapshot | null {
    if (!this.state || this.state.status === "complete" || this.state.status === "cancelled") {
      return null;
    }
    this.settleActiveWallClock();
    this.clearDeadlineTimer();
    this.state.status = "complete";
    this.state.terminalReason = reason ?? "Goal completed";
    this.state.updatedAt = Date.now();
    this.syncAndPersist();
    return this.goal;
  }

  markBlocked(reason?: string): GoalSnapshot | null {
    if (!this.state || this.state.status === "complete" || this.state.status === "cancelled") {
      return null;
    }
    this.settleActiveWallClock();
    this.clearDeadlineTimer();
    this.state.status = "blocked";
    this.state.terminalReason = reason ?? "Blocked";
    this.state.updatedAt = Date.now();
    this.syncAndPersist();
    return this.goal;
  }

  cancelGoal(reason = "Cancelled by user"): GoalSnapshot | null {
    if (!this.state || this.state.status === "complete" || this.state.status === "cancelled") {
      return this.goal;
    }
    this.settleActiveWallClock();
    this.clearDeadlineTimer();
    this.state.status = "cancelled";
    this.state.terminalReason = reason;
    this.state.updatedAt = Date.now();
    this.syncAndPersist();
    return this.goal;
  }

  updateBudget(input: UpdateGoalBudgetInput): GoalSnapshot | null {
    if (!this.state) return null;
    this.state.budget = {
      turnBudget: input.turnBudget !== undefined ? input.turnBudget : this.state.budget.turnBudget,
      tokenBudget: input.tokenBudget !== undefined ? input.tokenBudget : this.state.budget.tokenBudget,
      wallClockBudgetMs:
        input.wallClockBudgetMs !== undefined
          ? input.wallClockBudgetMs
          : this.state.budget.wallClockBudgetMs,
    };
    this.state.updatedAt = Date.now();
    this.checkBudgetExhausted();
    this.syncAndPersist();
    this.scheduleDeadline();
    return this.goal;
  }

  beginTurn(): void {
    this.turnReminderInjected = false;
    this.currentTurnGoalId = this.state?.status === "active" ? this.state.goalId : null;
  }

  consumeTurnReminder(visibleCount: number, waitForEnabled: boolean): string | undefined {
    if (this.turnReminderInjected) return undefined;
    this.turnReminderInjected = true;

    const snapshot = this.snapshot();
    if (!snapshot || snapshot.status === "complete" || snapshot.status === "cancelled") {
      this.lastHistoryCount = visibleCount;
      return undefined;
    }

    const disclosure: ReminderDisclosure = {
      goalId: snapshot.goalId,
      status: snapshot.status,
      objective: snapshot.objective,
      completionCriterion: snapshot.completionCriterion,
      budgetBand: isNearingGoalBudget(snapshot) ? "nearing" : "within",
      waitForEnabled,
    };
    const compacted = visibleCount < this.lastHistoryCount;
    const full =
      snapshot.status !== "active" ||
      compacted ||
      !this.lastDisclosure ||
      this.lastDisclosure.goalId !== disclosure.goalId ||
      this.lastDisclosure.status !== disclosure.status ||
      this.lastDisclosure.objective !== disclosure.objective ||
      this.lastDisclosure.completionCriterion !== disclosure.completionCriterion ||
      this.lastDisclosure.budgetBand !== disclosure.budgetBand ||
      this.lastDisclosure.waitForEnabled !== disclosure.waitForEnabled;

    this.lastDisclosure = disclosure;
    this.lastHistoryCount = visibleCount + 1;
    return buildGoalReminder(snapshot, { waitForEnabled, full });
  }

  recordTurnTokens(tokens: number): void {
    if (this.state?.status !== "active" || tokens <= 0) return;
    this.state.tokensUsed += tokens;
    this.state.updatedAt = Date.now();
    this.checkBudgetExhausted();
    this.syncAndPersist();
  }

  handleTurnEnded(end: {
    readonly stopReason: "completed" | "aborted" | "error";
    readonly error?: string;
  }): void {
    if (this.disposed || !this.state || this.state.status !== "active") return;

    if (end.stopReason === "aborted") {
      this.pauseGoal("Paused after interruption");
      return;
    }
    if (end.stopReason === "error") {
      this.state.lastError = end.error;
      this.pauseGoal(end.error ? `Paused after error: ${end.error}` : "Paused after turn error");
      return;
    }

    if (this.currentTurnGoalId === this.state.goalId || this.state.turnsUsed === 0) {
      this.state.turnsUsed += 1;
      this.state.updatedAt = Date.now();
    }

    if (this.checkBudgetExhausted()) {
      this.syncAndPersist();
      return;
    }

    this.syncAndPersist();
    this.triggerContinuationTurn();
  }

  private triggerContinuationTurn(): void {
    if (!this.context || this.disposed) return;
    const goalId = this.state?.goalId;
    const timer = setTimeout(() => {
      if (this.disposed || !this.context) return;
      if (!this.state || this.state.goalId !== goalId || this.state.status !== "active") return;
      const snapshot = this.snapshot();
      if (!snapshot) return;
      const message = UserMessage.create({
        content: [TextBlock.create({ text: buildGoalContinuationPrompt(snapshot) })],
      });
      this.context.pending.messages.push(message);
    }, 0);
    timer.unref();
  }

  private checkBudgetExhausted(): boolean {
    if (!this.state || this.state.status !== "active") return false;
    const { budget, turnsUsed, tokensUsed } = this.state;
    const elapsed = this.currentWallClockMs();
    if (budget.turnBudget !== null && turnsUsed >= budget.turnBudget) {
      this.markBlocked(`Turn budget reached (${turnsUsed}/${budget.turnBudget})`);
      return true;
    }
    if (budget.tokenBudget !== null && tokensUsed >= budget.tokenBudget) {
      this.markBlocked(`Token budget reached (${tokensUsed}/${budget.tokenBudget})`);
      return true;
    }
    if (budget.wallClockBudgetMs !== null && elapsed >= budget.wallClockBudgetMs) {
      this.markBlocked("Wall-clock budget reached");
      return true;
    }
    return false;
  }

  private scheduleDeadline(): void {
    this.clearDeadlineTimer();
    if (!this.state || this.state.status !== "active") return;
    const budgetMs = this.state.budget.wallClockBudgetMs;
    if (budgetMs === null) return;
    const remaining = Math.max(0, budgetMs - this.currentWallClockMs());
    if (remaining === 0) {
      this.markBlocked("Wall-clock budget reached");
      return;
    }
    const delay = Math.min(remaining, MAX_TIMEOUT_MS);
    this.deadlineTimer = setTimeout(() => {
      this.deadlineTimer = undefined;
      if (this.state?.status === "active") {
        if (this.currentWallClockMs() >= budgetMs) {
          this.markBlocked("Wall-clock budget reached");
          this.chatControl?.abort();
        } else {
          this.scheduleDeadline();
        }
      }
    }, delay);
    this.deadlineTimer.unref();
  }

  private clearDeadlineTimer(): void {
    if (this.deadlineTimer !== undefined) {
      clearTimeout(this.deadlineTimer);
      this.deadlineTimer = undefined;
    }
  }

  executeSlashCommand(args?: string): void {
    const arg = args?.trim() ?? "";
    const lower = arg.toLowerCase();

    if (arg.length === 0 || lower === "status") {
      return;
    }
    if (lower === "pause") {
      this.pauseGoal("Paused by user");
      return;
    }
    if (lower === "cancel" || lower === "stop") {
      this.cancelGoal("Cancelled by user");
      return;
    }
    if (lower === "resume") {
      this.resumeGoal();
      return;
    }

    const replace = lower.startsWith("replace ");
    const objective = (replace ? arg.slice("replace ".length) : arg).trim();
    this.createGoal({ objective, replace });
  }

  private currentWallClockMs(): number {
    if (!this.state) return 0;
    if (this.state.activeSinceMs === null) return this.state.wallClockMs;
    return this.state.wallClockMs + Math.max(0, Date.now() - this.state.activeSinceMs);
  }

  private settleActiveWallClock(): void {
    if (!this.state || this.state.activeSinceMs === null) return;
    this.state.wallClockMs = this.currentWallClockMs();
    this.state.activeSinceMs = null;
  }

  private snapshot(): GoalSnapshot | null {
    if (!this.state) return null;
    const wallClockMs = this.currentWallClockMs();
    const { budget } = this.state;
    return {
      goalId: this.state.goalId,
      objective: this.state.objective,
      completionCriterion: this.state.completionCriterion,
      status: this.state.status,
      turnsUsed: this.state.turnsUsed,
      tokensUsed: this.state.tokensUsed,
      wallClockMs,
      budget: {
        ...budget,
        remainingTurns:
          budget.turnBudget !== null ? Math.max(0, budget.turnBudget - this.state.turnsUsed) : null,
        remainingTokens:
          budget.tokenBudget !== null
            ? Math.max(0, budget.tokenBudget - this.state.tokensUsed)
            : null,
        remainingWallClockMs:
          budget.wallClockBudgetMs !== null
            ? Math.max(0, budget.wallClockBudgetMs - wallClockMs)
            : null,
      },
      terminalReason: this.state.terminalReason,
      lastError: this.state.lastError,
      createdAt: this.state.createdAt,
      updatedAt: this.state.updatedAt,
    };
  }

  private syncAndPersist(): void {
    this.goalHost.value = this.snapshot();
    this.persistState();
  }

  private async resolveStateId(): Promise<string | null> {
    if (!this.context) return null;
    const pendingRef = this.context.pending.meta.get(KimiGoalStateIdField);
    if (pendingRef !== undefined) return pendingRef;
    for await (const batch of this.context.readBackward()) {
      const ref = batch.meta.get(KimiGoalStateIdField);
      if (ref !== undefined) return ref;
    }
    return null;
  }

  private async loadPersistedGoal(): Promise<void> {
    if (!this.sqlite || !this.context) return;
    await this.sqlite.createTable(
      "kimi_goal_states",
      "id TEXT PRIMARY KEY, goal_id TEXT NOT NULL, objective TEXT NOT NULL, " +
        "completion_criterion TEXT, status TEXT NOT NULL, turns_used INTEGER NOT NULL, " +
        "tokens_used INTEGER NOT NULL, wall_clock_ms INTEGER NOT NULL, " +
        "turn_budget INTEGER, token_budget INTEGER, wall_clock_budget_ms INTEGER, " +
        "terminal_reason TEXT, last_error TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL",
    );
    const stateId = await this.resolveStateId();
    if (!stateId) return;

    await this.sqlite.flush();
    const row = (
      await this.sqlite.read<KimiGoalStateRow>(
        "SELECT goal_id, objective, completion_criterion, status, turns_used, tokens_used, " +
          "wall_clock_ms, turn_budget, token_budget, wall_clock_budget_ms, terminal_reason, " +
          "last_error, created_at, updated_at FROM kimi_goal_states WHERE id = ?",
        stateId,
      )
    )[0];
    if (!row) return;

    const recoveredPaused = row.status === "active";
    this.currentStateId = stateId;
    this.state = {
      goalId: row.goal_id,
      objective: row.objective,
      completionCriterion: row.completion_criterion ?? undefined,
      status: recoveredPaused ? "paused" : row.status,
      turnsUsed: row.turns_used,
      tokensUsed: row.tokens_used,
      wallClockMs: row.wall_clock_ms,
      activeSinceMs: null,
      budget: {
        turnBudget: row.turn_budget,
        tokenBudget: row.token_budget,
        wallClockBudgetMs: row.wall_clock_budget_ms,
      },
      terminalReason: recoveredPaused
        ? "Paused after session reload"
        : (row.terminal_reason ?? undefined),
      lastError: row.last_error ?? undefined,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
    this.goalHost.value = this.snapshot();
  }

  private persistState(): void {
    if (!this.state || !this.sqlite || !this.context) return;
    const s = this.state;
    const stateId = crypto.randomUUID();
    this.currentStateId = stateId;
    this.sqlite.write(
      "INSERT INTO kimi_goal_states " +
        "(id, goal_id, objective, completion_criterion, status, turns_used, tokens_used, wall_clock_ms, " +
        "turn_budget, token_budget, wall_clock_budget_ms, terminal_reason, last_error, created_at, updated_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      stateId,
      s.goalId,
      s.objective,
      s.completionCriterion ?? null,
      s.status,
      s.turnsUsed,
      s.tokensUsed,
      this.currentWallClockMs(),
      s.budget.turnBudget,
      s.budget.tokenBudget,
      s.budget.wallClockBudgetMs,
      s.terminalReason ?? null,
      s.lastError ?? null,
      s.createdAt,
      s.updatedAt,
    );
    this.context.pending.meta.set(KimiGoalStateIdField, stateId);
  }
}
