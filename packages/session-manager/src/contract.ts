import { brandedSchema } from "@harness/brand/zod";
import { defineRpcContract, rpc } from "@harness/rpc";
import { z } from "zod";
import type { SessionId } from "./types.ts";

export const SessionsRpcContract = defineRpcContract("sessions", {
  create: rpc.call(
    z.object({
      id: brandedSchema<SessionId>(z.string()).optional(),
    }),
    brandedSchema<SessionId>(z.string()),
  ),
  remove: rpc.call(z.object({ id: brandedSchema<SessionId>(z.string()) }), z.void()),
});
