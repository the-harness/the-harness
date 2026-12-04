import { defineRpcContract, rpc } from "@harness/rpc";
import { SessionSummarySchema, type SessionSummary } from "@harness/session-catalog/types";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import type { SessionView } from "@harness/ui-sessions";
import { z } from "zod";

export const ArchivedSessionSchema = z.object({
  summary: SessionSummarySchema,
  archivedAt: z.number().optional(),
});

export type ArchivedSession = Readonly<Omit<z.infer<typeof ArchivedSessionSchema>, "summary">> & {
  readonly summary: SessionSummary;
};

export interface ArchivedSessionView {
  readonly session: SessionView;
  readonly archivedAt?: number;
}

export const SessionArchiveStateSyncContract = defineStateSyncContract("session-archive", {
  items: stateSync.array(z.custom<ArchivedSession>()),
});

export const SessionArchiveRpcContract = defineRpcContract("session-archive", {
  archive: rpc.call(z.object({ id: z.string() }), z.void()),
  unarchive: rpc.call(z.object({ id: z.string() }), z.void()),
  remove: rpc.call(z.object({ id: z.string() }), z.void()),
});

export type { SessionSummary };
