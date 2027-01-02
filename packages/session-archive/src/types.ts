import { brandedSchema } from "@harness/brand/zod";
import { defineRpcContract, rpc } from "@harness/rpc";
import type { SessionId } from "@harness/session-manager/types";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { z } from "zod";

export interface ArchivedSessionItem {
  readonly id: SessionId;
  readonly workspaceId: WorkspaceId;
  readonly parentId?: SessionId;
  readonly title: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly archivedAt: number;
}

export interface ArchiveCursor {
  readonly archivedAt: number;
  readonly id: SessionId;
}

export interface ArchivePage {
  readonly items: readonly ArchivedSessionItem[];
  readonly nextCursor?: ArchiveCursor;
  readonly hasMore: boolean;
}

const ArchiveCursorSchema = z.object({
  archivedAt: z.number(),
  id: brandedSchema<SessionId>(z.string()),
});

export const SessionArchiveRpcContract = defineRpcContract("session-archive", {
  list: rpc.call(
    z.object({
      cursor: ArchiveCursorSchema.optional(),
      limit: z.number().int().min(1).max(100).optional(),
      query: z.string().optional(),
    }),
    z.custom<ArchivePage>(),
  ),
  archive: rpc.call(z.object({ id: brandedSchema<SessionId>(z.string()) }), z.void()),
  unarchive: rpc.call(z.object({ id: brandedSchema<SessionId>(z.string()) }), z.void()),
});
