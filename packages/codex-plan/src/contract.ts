import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { z } from "zod";

const modeSchema = z.enum(["default", "plan"]);

export const CodexPlanStateSyncContract = defineStateSyncContract("codex-plan", {
  mode: stateSync.value(modeSchema),
});

export const CodexPlanRpcContract = defineRpcContract("codex-plan", {
  setMode: rpc.call(z.object({ mode: modeSchema }), modeSchema),
});
