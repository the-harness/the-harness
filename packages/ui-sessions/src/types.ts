import { brand } from "@harness/brand";
import { sessionPresetIdField, type AgentPresetId } from "@harness/agent-preset/types";
import { sessionUpdatedAtField } from "@harness/session-digest/types";
import { sessionModelIdField } from "@harness/model-selection/types";
import {
  SessionDigest,
  sessionCreatedAtField,
  sessionWorkspaceIdField,
} from "@harness/session-digest/types";
import type { SessionId, SessionInfo } from "@harness/session-manager/types";
import { sessionTitleField } from "@harness/session-title/types";
import type { WorkspaceId } from "@harness/workspace-catalog/types";

export { SessionDigest, SessionOriginField } from "@harness/session-digest/types";
export {
  SessionDigestRpcContract,
  SessionDigestStateSyncContract,
} from "@harness/session-digest/contract";
export { SessionsRpcContract, SessionsStateSyncContract } from "@harness/session-manager/contract";
export type { SessionId, SessionInfo } from "@harness/session-manager/types";
export { SessionTitleRpcContract } from "@harness/session-title/contract";

export interface SessionView {
  readonly id: SessionId;
  readonly workspaceId: WorkspaceId;
  readonly parentId?: SessionId;
  readonly title: string;
  readonly label?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly modelId?: string;
  readonly presetId?: AgentPresetId;
  readonly draft?: true;
  readonly digest: SessionDigest;
}

export function toSessionView(
  info: SessionInfo,
  digestFields: Readonly<Record<string, unknown>> | undefined,
  resolveLabel: (digest: SessionDigest) => string | undefined,
  resolveDigest: (
    id: SessionId,
    rawDigest: Readonly<Record<string, unknown>> | undefined,
  ) => SessionDigest = (_id, raw) => SessionDigest.deserialize(raw),
): SessionView {
  const digest = resolveDigest(info.id, digestFields);
  const createdAt = digest.get(sessionCreatedAtField) ?? 0;
  const label = resolveLabel(digest);
  return {
    id: info.id,
    workspaceId: digest.get(sessionWorkspaceIdField) || brand<WorkspaceId>("default"),
    parentId: info.parentId,
    title: digest.get(sessionTitleField) ?? label ?? "New conversation",
    label,
    createdAt,
    updatedAt: digest.get(sessionUpdatedAtField) ?? createdAt,
    modelId: digest.get(sessionModelIdField),
    presetId: digest.get(sessionPresetIdField),
    draft: info.draft,
    digest,
  };
}
