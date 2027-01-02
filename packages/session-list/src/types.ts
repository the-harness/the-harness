import { brandedSchema } from "@harness/brand/zod";
import type { SessionId } from "@harness/session-manager/types";
import type { SessionStatusView } from "@harness/session-status/types";
import { ExtensibleVariants, variant } from "@harness/variants";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { z } from "zod";

export interface SessionListItem {
  readonly id: SessionId;
  readonly parentId?: SessionId;
  readonly workspaceId?: WorkspaceId;
  readonly title: string;
  readonly updatedAt: number;
  readonly pinnedAt?: number;
  readonly status?: SessionStatusView;
  readonly hasChildren: boolean;
}

export interface SessionListCursor {
  readonly updatedAt: number;
  readonly id: SessionId;
}

// Extensible interface: subclass with @variant "<author>:<package>:<name>" to define a session list bucket.
@variant("core:session-list:bucket")
export abstract class SessionListBucket extends ExtensibleVariants {
  abstract key(): string;
  abstract matches(item: SessionListItem): boolean;
}

@variant("core:session-list:bucket:workspace")
export class WorkspaceSessionBucket extends SessionListBucket.withFields({
  workspaceId: brandedSchema<WorkspaceId>(z.string()),
}) {
  override key(): string {
    return `workspace:${this.workspaceId}`;
  }

  override matches(item: SessionListItem): boolean {
    return item.parentId === undefined && item.workspaceId === this.workspaceId;
  }
}

@variant("core:session-list:bucket:ungrouped")
export class UngroupedSessionBucket extends SessionListBucket {
  override key(): string {
    return "ungrouped";
  }

  override matches(item: SessionListItem): boolean {
    return item.parentId === undefined && item.workspaceId === undefined;
  }
}

@variant("core:session-list:bucket:children")
export class ChildrenSessionBucket extends SessionListBucket.withFields({
  parentId: brandedSchema<SessionId>(z.string()),
}) {
  override key(): string {
    return `children:${this.parentId}`;
  }

  override matches(item: SessionListItem): boolean {
    return item.parentId === this.parentId;
  }
}

export interface SessionListPage {
  readonly items: readonly SessionListItem[];
  readonly nextCursor?: SessionListCursor;
  readonly hasMore: boolean;
  readonly remainingCount: number;
}
