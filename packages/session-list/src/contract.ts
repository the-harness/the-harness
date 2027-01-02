import { brandedSchema } from "@harness/brand/zod";
import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import type { SessionId } from "@harness/session-manager/types";
import { z } from "zod";
import { SessionListBucket, type SessionListItem, type SessionListPage } from "./types.ts";

const SessionIdSchema = brandedSchema<SessionId>(z.string());

const SessionListCursorSchema = z.object({
  updatedAt: z.number(),
  id: SessionIdSchema,
});

const ListBucketInputSchema = z.object({
  bucket: SessionListBucket.schema(),
  cursor: SessionListCursorSchema.optional(),
  limit: z.number().int().min(1).max(100).default(20),
});

export const SessionListStateSyncContract = defineStateSyncContract("session-list", {
  hotItems: stateSync.array(z.custom<SessionListItem>()),
  removedIds: stateSync.array(SessionIdSchema, { getId: (id) => id }),
});

export const SessionListRpcContract = defineRpcContract("session-list", {
  listBucket: rpc.call(ListBucketInputSchema, z.custom<SessionListPage>()),
  resolveAncestors: rpc.call(
    z.object({ id: SessionIdSchema }),
    z.custom<readonly SessionListItem[]>(),
  ),
});
