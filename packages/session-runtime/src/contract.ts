import { brandedSchema } from "@harness/brand/zod";
import { defineRpcContract, rpc } from "@harness/rpc";
import type { SessionId } from "@harness/session-manager/types";
import { z } from "zod";

export const SessionRuntimeRpcContract = defineRpcContract("sessionRuntime", {
  activate: rpc.call(z.object({ id: brandedSchema<SessionId>(z.string()) }), z.void()),
});
