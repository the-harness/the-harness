import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { z } from "zod";

export const DshPlanStateSyncContract = defineStateSyncContract("dsh-plan", {
  active: stateSync.value(z.boolean()),
});

export const DshPlanRpcContract = defineRpcContract("dsh-plan", {
  setActive: rpc.call(z.object({ active: z.boolean() }), z.boolean()),
});
