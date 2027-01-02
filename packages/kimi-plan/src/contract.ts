import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { z } from "zod";

export const KimiPlanStateSyncContract = defineStateSyncContract("kimi-plan", {
  active: stateSync.value(z.boolean()),
});

export const KimiPlanRpcContract = defineRpcContract("kimi-plan", {
  setActive: rpc.call(z.object({ active: z.boolean() }), z.boolean()),
});
