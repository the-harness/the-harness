import { AgentLoop, SupplementaryField } from "@harness/agent-loop";
import { AgentPresetRegistry } from "@harness/agent-preset";
import { ChatSession } from "@harness/chat-session";
import { Context } from "@harness/context";
import { inject, optionalInject, type Scope } from "@harness/di";
import { MessageMeta, TextBlock, UserMessage } from "@harness/llm";
import { SessionCatalog } from "@harness/session-catalog";
import { SessionManager } from "@harness/session-manager";
import { BuiltinSlashCommand, SlashCommandRegistry } from "@harness/slash-commands";
import { SqliteService } from "@harness/sqlite";
import { SyncedValueHost } from "@harness/state-sync";
import { ToolCallService } from "@harness/tool-call";
import { WorkspaceCatalog } from "@harness/workspace-catalog";
import { onScopeDispose, watch } from "reactivity";
import {
  buildGoalContinuationPrompt,
  buildGoalReminder,
  isNearingGoalBudget,
} from "./prompts.ts";
import type {
  CreateGoalInput,
  GoalBudget,
  GoalSnapshot,
  GoalStatus,
  UpdateGoalBudgetInput,
} from "./types.ts";

const MAX_OBJECTIVE_LENGTH = 4000;
const MAX_TIMEOUT_MS = 2_147_483_647;

export class GoalSlashCommand extends BuiltinSlashCommand {
  override readonly name = "goal";
  override readonly description =
    "Start or manage goal mode (/goal <objective>, status, pause, resume, cancel)";
  override readonly argumentHint = "[<objective>|status|pause|resume|cancel]";
}

interface PersistedGoalRow {
  readonly session_id: string;
  readonly goal_id: string;
  readonly objective: string;
  readonly completion_criterion: string | null;
  readonly status: GoalStatus;
  readonly turns_used: number;
  readonly tokens_used: number;
  readonly wall_clock_ms: number;
  readonly budget_json: string;
  readonly terminal_reason: string | null;
  readonly last_error: string | null;
  readonly created_at: number;
  readonly updated_at: number;
}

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

/** 会话级 Goal Mode 服务：管理目标生命周期、预算、自动续轮与持久化。 */
export class KimiGoalService {
  readonly sessionId: string;
  readonly goalHost = new SyncedValueHost<GoalSnapshot | null>(null);

  private readonly sessionManager = optionalInject(SessionManager);
  private readonly chatSession = optionalInject(ChatSession);
  private readonly sqlite = optionalInject(SqliteService);
  private readonly catalog = inject(SessionCatalog);
  private readonly presets = optionalInject(AgentPresetRegistry);
  private readonly workspaces = optionalInject(WorkspaceCatalog);
  private readonly slashCommands = inject(SlashCommandRegistry);

  private readonly mountedLoops = new WeakSet<AgentLoop>();
  private state: InternalGoalState | null = null;
  private deadlineTimer: ReturnType<typeof setTimeout> | undefined;
  private turnReminderInjected = false;
  private lastDisclosure: ReminderDisclosure | undefined;
  private lastHistoryCount = 0;
  private currentTurnGoalId: string | null = null;
  private disposed = false;

  private get sessionScope(): Scope | undefined {
    return this.sessionManager?.get(this.sessionId);
  }

  constructor(sessionId: string) {
    this.sessionId = sessionId;
    this.loadPersistedGoal();

    const command = new GoalSlashCommand();
    command.execute = (args?: string) => this.executeSlashCommand(args);
    this.slashCommands.hooks.collect.use((_, next) =>
      this.isKimiSession() ? [...next(), command] : next(),
    );

    if (this.chatSession) {
      this.chatSession.hooks.runEnd.use((end, next) => {
        next();
        this.handleTurnEnded(end);
      });
    }

    const stopPresetWatch = watch(
      () => this.catalog.get(this.sessionId)?.presetId,
      (presetId) => {
        if (
          presetId !== undefined &&
          presetId !== "kimi-coding-agent" &&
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
      if (this.state?.status === "active") {
        this.settleActiveWallClock();
        this.state.status = "paused";
        this.state.terminalReason = "Paused after session closed";
        this.state.updatedAt = Date.now();
        this.persistState();
      }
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

  mountAgentHooks(): void {
    const loop = this.sessionScope?.getOptional(AgentLoop);
    const context = this.sessionScope?.getOptional(Context);
    const toolCall = this.sessionScope?.getOptional(ToolCallService);
    if (!loop || !context || this.mountedLoops.has(loop)) return;
    this.mountedLoops.add(loop);

    const stopWatch = watch(
      () => loop.isRunning,
      (running, wasRunning) => {
        if (running && !wasRunning) {
          this.turnReminderInjected = false;
          this.currentTurnGoalId = this.state?.status === "active" ? this.state.goalId : null;
        }
      },
    );
    onScopeDispose(stopWatch);

    loop.hooks.transformContext.use(async (input, next) => {
      const payload = await next(input);
      if (this.turnReminderInjected) return payload;
      this.turnReminderInjected = true;

      const snapshot = this.snapshot();
      if (!snapshot || snapshot.status === "complete" || snapshot.status === "cancelled") {
        this.lastHistoryCount = payload.messages.length;
        return payload;
      }

      const waitForEnabled = toolCall?.tools.some((t) => t.name === "WaitFor") ?? false;
      const disclosure: ReminderDisclosure = {
        goalId: snapshot.goalId,
        status: snapshot.status,
        objective: snapshot.objective,
        completionCriterion: snapshot.completionCriterion,
        budgetBand: isNearingGoalBudget(snapshot) ? "nearing" : "within",
        waitForEnabled,
      };
      const compacted = payload.messages.length < this.lastHistoryCount;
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
      this.lastHistoryCount = payload.messages.length;

      const reminder = UserMessage.create({
        content: [
          TextBlock.create({
            text: `<system-reminder>\n${buildGoalReminder(snapshot, { waitForEnabled, full })}\n</system-reminder>`,
          }),
        ],
        meta: new MessageMeta().set(SupplementaryField, true),
      });
      context.pending.push(reminder);
      return { ...payload, messages: [...payload.messages, reminder] };
    });

    loop.hooks.handleOutput.use(async ({ response }, next) => {
      await next();
      if (this.state?.status === "active" && response.usage) {
        const tokens = response.usage.outputTokens || response.usage.totalTokens;
        if (tokens > 0) {
          this.state.tokensUsed += tokens;
          this.state.updatedAt = Date.now();
          this.checkBudgetExhausted();
          this.syncAndPersist();
        }
      }
    });
  }

  private handleTurnEnded(end: {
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
    if (!this.chatSession || this.disposed) return;
    const goalId = this.state?.goalId;
    const timer = setTimeout(() => {
      if (this.disposed || !this.chatSession) return;
      if (!this.state || this.state.goalId !== goalId || this.state.status !== "active") return;
      const snapshot = this.snapshot();
      if (!snapshot) return;
      const message = UserMessage.create({
        content: [TextBlock.create({ text: buildGoalContinuationPrompt(snapshot) })],
      });
      this.chatSession.append(message, { trigger: true });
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
          this.chatSession?.abort();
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

  private executeSlashCommand(args?: string): void {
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

  private isKimiSession(): boolean {
    const summary = this.catalog.get(this.sessionId);
    const effectivePreset =
      summary?.presetId ??
      this.workspaces?.resolve(summary?.workspaceId)?.defaultPresetId ??
      this.presets?.defaultId;
    return effectivePreset === "kimi-coding-agent";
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

  private loadPersistedGoal(): void {
    if (!this.sqlite) return;
    this.sqlite.createTable(
      "kimi_goal",
      "session_id TEXT PRIMARY KEY, goal_id TEXT NOT NULL, objective TEXT NOT NULL, " +
        "completion_criterion TEXT, status TEXT NOT NULL, turns_used INTEGER NOT NULL DEFAULT 0, " +
        "tokens_used INTEGER NOT NULL DEFAULT 0, wall_clock_ms INTEGER NOT NULL DEFAULT 0, " +
        "budget_json TEXT NOT NULL, terminal_reason TEXT, last_error TEXT, " +
        "created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL",
    );
    const row = this.sqlite.read<PersistedGoalRow>(
      "SELECT * FROM kimi_goal WHERE session_id = ?",
      this.sessionId,
    )[0];
    if (!row) return;

    const budget = JSON.parse(row.budget_json) as GoalBudget;
    const recoveredPaused = row.status === "active";
    this.state = {
      goalId: row.goal_id,
      objective: row.objective,
      completionCriterion: row.completion_criterion ?? undefined,
      status: recoveredPaused ? "paused" : row.status,
      turnsUsed: row.turns_used,
      tokensUsed: row.tokens_used,
      wallClockMs: row.wall_clock_ms,
      activeSinceMs: null,
      budget,
      terminalReason: recoveredPaused
        ? "Paused after session reload"
        : (row.terminal_reason ?? undefined),
      lastError: row.last_error ?? undefined,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
    this.goalHost.value = this.snapshot();
    if (recoveredPaused) {
      this.persistState();
    }
  }

  private persistState(): void {
    if (!this.sqlite || !this.state) return;
    const s = this.state;
    this.sqlite.write(() => [
      [
        `INSERT INTO kimi_goal (
          session_id, goal_id, objective, completion_criterion, status,
          turns_used, tokens_used, wall_clock_ms, budget_json,
          terminal_reason, last_error, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(session_id) DO UPDATE SET
          goal_id = excluded.goal_id,
          objective = excluded.objective,
          completion_criterion = excluded.completion_criterion,
          status = excluded.status,
          turns_used = excluded.turns_used,
          tokens_used = excluded.tokens_used,
          wall_clock_ms = excluded.wall_clock_ms,
          budget_json = excluded.budget_json,
          terminal_reason = excluded.terminal_reason,
          last_error = excluded.last_error,
          created_at = excluded.created_at,
          updated_at = excluded.updated_at`,
        this.sessionId,
        s.goalId,
        s.objective,
        s.completionCriterion ?? null,
        s.status,
        s.turnsUsed,
        s.tokensUsed,
        s.wallClockMs,
        JSON.stringify(s.budget),
        s.terminalReason ?? null,
        s.lastError ?? null,
        s.createdAt,
        s.updatedAt,
      ],
    ]);
  }
}
