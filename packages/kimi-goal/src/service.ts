import { sessionPresetField } from "@harness/agent-preset";
import type { AgentPresetId } from "@harness/agent-preset/types";
import { brand } from "@harness/brand";
import { ChatControlService } from "@harness/chat-control";
import { ChatQueueService } from "@harness/chat-queue";
import { NoticeMessage } from "@harness/chat-transcript";
import { Context, ContextState } from "@harness/context";
import { CurrentScope, inject, onServiceInit, optionalInject } from "@harness/di";
import { TextBlock, UserMessage } from "@harness/llm";
import { SessionDigestService, SessionDigestStore } from "@harness/session-digest";
import type { SessionId } from "@harness/session-manager/types";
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

const PersistedKimiGoalSchema = z.object({
  goalId: z.string(),
  objective: z.string(),
  completionCriterion: z.string().optional(),
  status: z.enum(["active", "paused", "complete", "failed", "cancelled"]),
  turnsUsed: z.number(),
  tokensUsed: z.number(),
  wallClockMs: z.number(),
  budget: z.object({
    turnBudget: z.number().nullable(),
    tokenBudget: z.number().nullable(),
    wallClockBudgetMs: z.number().nullable(),
  }),
  terminalReason: z.string().optional(),
  lastError: z.string().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

export const KimiGoalStateField = ContextState.defineField(
  "kimi:goal:state",
  PersistedKimiGoalSchema.nullable(),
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
  private readonly queue = optionalInject(ChatQueueService);
  private readonly chatControl = optionalInject(ChatControlService);
  private readonly digestStore = optionalInject(SessionDigestStore);

  private state: InternalGoalState | null = null;
  private writingState = false;
  private deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  private turnReminderInjected = false;
  private lastDisclosure: ReminderDisclosure | undefined;
  private lastHistoryCount = 0;
  private currentTurnGoalId: string | null = null;
  private disposed = false;

  constructor() {
    watch(
      () => this.context?.state.get(KimiGoalStateField) ?? null,
      (persisted) => {
        if (this.writingState) return;
        this.clearDeadlineTimer();
        if (!persisted) {
          this.state = null;
          this.goalHost.value = null;
          return;
        }
        this.state = {
          goalId: persisted.goalId,
          objective: persisted.objective,
          completionCriterion: persisted.completionCriterion,
          status: persisted.status,
          turnsUsed: persisted.turnsUsed,
          tokensUsed: persisted.tokensUsed,
          wallClockMs: persisted.wallClockMs,
          activeSinceMs: null,
          budget: { ...persisted.budget },
          terminalReason: persisted.terminalReason,
          lastError: persisted.lastError,
          createdAt: persisted.createdAt,
          updatedAt: persisted.updatedAt,
        };
        this.goalHost.value = this.snapshot();
      },
      { immediate: true, flush: "sync" },
    );

    onServiceInit(() => {
      if (this.state?.status === "active") {
        this.state = {
          ...this.state,
          status: "paused",
          activeSinceMs: null,
          terminalReason: "Paused after session reload",
        };
        this.goalHost.value = this.snapshot();
      }
    });

    const stopPresetWatch = watch(
      () => this.digestStore?.digests.get(this.sessionId)?.get(sessionPresetField)?.id,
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
      this.context.pending.push(
        UserMessage.create({
          content: [TextBlock.create({ text: buildGoalContinuationPrompt(snapshot) })],
        }),
      );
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

  async executeSlashCommand(args?: string): Promise<void> {
    const arg = args?.trim() ?? "";
    const lower = arg.toLowerCase();

    if (arg.length === 0 || lower === "status") {
      const g = this.goal;
      this.context?.pending.push(
        NoticeMessage.create({
          text: g
            ? `Goal (${g.status}): ${g.objective} (${g.turnsUsed} turns)`
            : "No active goal. Use /goal <objective> to start.",
        }),
      );
      return;
    }
    if (lower === "pause") {
      if (!this.state) {
        this.context?.pending.push(
          NoticeMessage.create({ text: "No active goal.", severity: "warning" }),
        );
        return;
      }
      this.pauseGoal("Paused by user");
      this.context?.pending.push(NoticeMessage.create({ text: "Goal paused" }));
      return;
    }
    if (lower === "cancel" || lower === "stop") {
      if (!this.state) {
        this.context?.pending.push(
          NoticeMessage.create({ text: "No active goal.", severity: "warning" }),
        );
        return;
      }
      this.cancelGoal("Cancelled by user");
      this.context?.pending.push(NoticeMessage.create({ text: "Goal cancelled" }));
      return;
    }
    if (lower === "resume") {
      if (!this.state) {
        this.context?.pending.push(
          NoticeMessage.create({ text: "No active goal.", severity: "warning" }),
        );
        return;
      }
      await this.queue?.hooks.validateSubmit.run(undefined, () => undefined);
      this.resumeGoal({ triggerTurn: true });
      this.context?.pending.push(NoticeMessage.create({ text: "Goal resumed" }));
      return;
    }

    await this.queue?.hooks.validateSubmit.run(undefined, () => undefined);
    const replace = lower.startsWith("replace ");
    const objective = (replace ? arg.slice("replace ".length) : arg).trim();
    const goal = this.createGoal({ objective, replace });
    await this.queue?.submit({
      message: UserMessage.create({
        content: [TextBlock.create({ text: goal.objective })],
      }),
    });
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

  private persistState(): void {
    if (!this.context) return;
    const s = this.state;
    this.writingState = true;
    try {
      if (!s) {
        this.context.state.set(KimiGoalStateField, null);
        return;
      }
      this.context.state.set(KimiGoalStateField, {
        goalId: s.goalId,
        objective: s.objective,
        ...(s.completionCriterion !== undefined ? { completionCriterion: s.completionCriterion } : {}),
        status: s.status,
        turnsUsed: s.turnsUsed,
        tokensUsed: s.tokensUsed,
        wallClockMs: this.currentWallClockMs(),
        budget: {
          turnBudget: s.budget.turnBudget,
          tokenBudget: s.budget.tokenBudget,
          wallClockBudgetMs: s.budget.wallClockBudgetMs,
        },
        ...(s.terminalReason !== undefined ? { terminalReason: s.terminalReason } : {}),
        ...(s.lastError !== undefined ? { lastError: s.lastError } : {}),
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
      });
    } finally {
      this.writingState = false;
    }
  }
}
