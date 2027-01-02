import type { SessionId } from "@harness/session-manager/types";

export interface DecisionOption {
  readonly id: string;
  readonly label: string;
  readonly recommended?: boolean;
}

export interface DecisionEvidence {
  readonly label: string;
  readonly urlOrPath: string;
}

export interface DecisionResolution {
  readonly optionId: string;
  readonly note?: string;
  readonly resolvedAt: number;
}

export type DecisionStatus = "pending" | "resolved";

export interface DecisionItem {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly summary: string;
  readonly evidence?: readonly DecisionEvidence[];
  readonly options: readonly DecisionOption[];
  readonly replyToSessionId?: SessionId;
  readonly status: DecisionStatus;
  readonly createdAt: number;
  readonly resolution?: DecisionResolution;
}

export interface DecisionEnqueueInput {
  readonly kind: string;
  readonly title: string;
  readonly summary: string;
  readonly evidence?: readonly DecisionEvidence[];
  readonly options: readonly DecisionOption[];
  readonly replyToSessionId?: SessionId;
}

export interface DecisionResolveInput {
  readonly optionId: string;
  readonly note?: string;
}

export interface DecisionListOptions {
  readonly status?: DecisionStatus;
}
