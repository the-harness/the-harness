import { defineRpcContract, rpc } from "@harness/rpc";
import type { ArchivedSessionRecord } from "@harness/session-manager/types";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import type { SessionView } from "@harness/ui-sessions";
import { z } from "zod";

export type { ArchivedSessionRecord };

export interface ArchivedSessionView {
  readonly session: SessionView;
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
