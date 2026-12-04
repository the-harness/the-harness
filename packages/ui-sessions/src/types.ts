import { SessionSummarySchema, type SessionSummary } from "@harness/session-catalog/types";
import type { SessionMeta } from "@harness/session-catalog/types";

export { SessionMeta, SessionOriginField } from "@harness/session-catalog/types";
export { SessionSummarySchema, type SessionSummary };

export interface SessionView {
  readonly id: string;
  readonly workspaceId: string;
  readonly parentId?: string;
  readonly title: string;
  readonly label?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly pinnedAt?: number;
  readonly modelId?: string;
  readonly presetId?: string;
  readonly draft?: true;
  readonly meta: SessionMeta;
}

export { SessionsRpcContract, SessionsStateSyncContract } from "@harness/session-manager/contract";
