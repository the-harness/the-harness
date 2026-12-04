export type GoalStatus = "active" | "paused" | "complete" | "blocked" | "cancelled";

export interface GoalBudget {
  readonly turnBudget: number | null;
  readonly tokenBudget: number | null;
  readonly wallClockBudgetMs: number | null;
}

export interface GoalBudgetSnapshot extends GoalBudget {
  readonly remainingTurns: number | null;
  readonly remainingTokens: number | null;
  readonly remainingWallClockMs: number | null;
}

export interface GoalSnapshot {
  readonly goalId: string;
  readonly objective: string;
  readonly completionCriterion?: string;
  readonly status: GoalStatus;
  readonly turnsUsed: number;
  readonly tokensUsed: number;
  readonly wallClockMs: number;
  readonly budget: GoalBudgetSnapshot;
  readonly terminalReason?: string;
  readonly lastError?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface CreateGoalInput {
  readonly objective: string;
  readonly completionCriterion?: string;
  readonly turnBudget?: number | null;
  readonly tokenBudget?: number | null;
  readonly wallClockBudgetMs?: number | null;
}

export interface UpdateGoalBudgetInput {
  readonly turnBudget?: number | null;
  readonly tokenBudget?: number | null;
  readonly wallClockBudgetMs?: number | null;
}
