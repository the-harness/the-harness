import type { Branded } from "@harness/brand";

export type SessionId = Branded<"SessionId">;

export interface SessionInfo {
  readonly id: SessionId;
  readonly parentId?: SessionId;
  readonly draft?: true;
}

export interface ArchivedSessionRecord {
  readonly id: SessionId;
  readonly parentId?: SessionId;
  readonly archivedAt?: number;
}
