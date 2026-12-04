import { defineRpcContract, rpc } from "@harness/rpc";
import { SessionSummarySchema, type SessionSummary } from "@harness/session-catalog/types";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { z } from "zod";

export const SessionsStateSyncContract = defineStateSyncContract("sessions", {
  items: stateSync.array(z.custom<SessionSummary>()),
});

export const SessionsRpcContract = defineRpcContract("sessions", {
  create: rpc.call(z.object({ id: z.string(), workspaceId: z.string() }), z.void()),
  rename: rpc.call(z.object({ id: z.string(), title: z.string() }), z.void()),
  setMeta: rpc.call(
    z.object({ id: z.string(), meta: z.record(z.string(), z.unknown()).optional() }),
    z.void(),
  ),
  pin: rpc.call(z.object({ id: z.string() }), z.void()),
  unpin: rpc.call(z.object({ id: z.string() }), z.void()),
  remove: rpc.call(z.object({ id: z.string() }), z.void()),
});
