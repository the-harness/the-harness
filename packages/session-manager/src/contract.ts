import { brandedSchema } from "@harness/brand/zod";
import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { z } from "zod";
import type { SessionId, SessionInfo } from "./types.ts";

export const SessionsStateSyncContract = defineStateSyncContract("sessions", {
  items: stateSync.array(z.custom<SessionInfo>()),
});

export const SessionsRpcContract = defineRpcContract("sessions", {
  create: rpc.call(
    z.object({
      id: brandedSchema<SessionId>(z.string()).optional(),
      parentId: brandedSchema<SessionId>(z.string()).optional(),
      draft: z.literal(true).optional(),
    }),
    z.void(),
  ),
  remove: rpc.call(z.object({ id: brandedSchema<SessionId>(z.string()) }), z.void()),
  undraft: rpc.call(z.object({ id: brandedSchema<SessionId>(z.string()) }), z.void()),
});
