import { brandedSchema } from "@harness/brand/zod";
import { defineRpcContract, rpc } from "@harness/rpc";
import type { SessionId } from "@harness/session-manager/types";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { z } from "zod";

export const SessionPinStateSyncContract = defineStateSyncContract("session-pin", {
  pinned: stateSync.record(z.number()),
});

export const SessionPinRpcContract = defineRpcContract("session-pin", {
  pin: rpc.call(z.object({ id: brandedSchema<SessionId>(z.string()) }), z.void()),
  unpin: rpc.call(z.object({ id: brandedSchema<SessionId>(z.string()) }), z.void()),
});
