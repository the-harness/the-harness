import { defineRpcContract, rpc } from "@harness/rpc";
import type { ArchivedSessionRecord, SessionId } from "@harness/session-manager/types";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { z } from "zod";

export type { ArchivedSessionRecord };

export interface ArchivedSessionSummary {
  readonly id: SessionId;
  readonly workspaceId: WorkspaceId;
  readonly parentId?: SessionId;
  readonly title: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface ArchivedSessionView {
  readonly session: ArchivedSessionSummary;
  readonly archivedAt?: number;
}

export const SessionArchiveStateSyncContract = defineStateSyncContract("session-archive", {
  items: stateSync.array(z.custom<ArchivedSessionRecord>()),
});

export const SessionArchiveRpcContract = defineRpcContract("session-archive", {
  archive: rpc.call(z.object({ id: z.string() }), z.void()),
  unarchive: rpc.call(z.object({ id: z.string() }), z.void()),
  remove: rpc.call(z.object({ id: z.string() }), z.void()),
});
