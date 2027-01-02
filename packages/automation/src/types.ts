export type AutomationHealthStatus = "active" | "disabled" | "faulted" | "load_error";

export type AutomationRunStatus =
  | "running"
  | "success"
  | "failed"
  | "skipped"
  | "cancelled"
  | "interrupted";

export type AutomationMisfirePolicy = "skip" | "catchup-once";

export interface AutomationDefinition {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly restartLimit?: number;
  readonly setup?: () => void;
  readonly run?: (signal: AbortSignal, payload?: unknown) => Promise<void> | void;
}

export type CronScheduleOptions =
  | {
      readonly id: string;
      readonly cron: string;
      readonly timezone?: string;
      readonly persistent?: boolean;
      readonly misfire?: AutomationMisfirePolicy;
      readonly misfireGraceMs?: number;
    }
  | {
      readonly id: string;
      readonly everyMs: number;
      readonly mode?: "fixed" | "after-finish";
      readonly persistent?: boolean;
      readonly misfire?: AutomationMisfirePolicy;
      readonly misfireGraceMs?: number;
    };

export interface RunAutomationOptions {
  readonly source: string;
  readonly scheduledAt?: number;
  readonly meta?: Record<string, unknown>;
}

export interface AutomationRunInfo {
  readonly id: string;
  readonly automationId: string;
  readonly source: string;
  readonly status: AutomationRunStatus;
  readonly scheduledAt?: number;
  readonly startedAt: number;
  readonly finishedAt?: number;
  readonly summary?: string;
  readonly error?: string;
  readonly logPath?: string;
  readonly meta?: Record<string, unknown>;
}

export interface AutomationSnapshot {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly status: AutomationHealthStatus;
  readonly enabled: boolean;
  readonly hasRunHandler: boolean;
  readonly hasState: boolean;
  readonly stateLabel?: string;
  readonly stateData?: Record<string, unknown>;
  readonly nextWakeAt?: number;
  readonly activeRunCount: number;
  readonly consecutiveInterrupts: number;
  readonly error?: string;
  readonly lastRun?: AutomationRunInfo;
}
