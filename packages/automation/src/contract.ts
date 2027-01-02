import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { z } from "zod";
import type { AutomationRunInfo, AutomationSnapshot } from "./types.ts";

export const AutomationStateSyncContract = defineStateSyncContract("automation", {
  items: stateSync.array(z.custom<AutomationSnapshot>()),
  activeRuns: stateSync.array(z.custom<AutomationRunInfo>()),
});

export const AutomationRpcContract = defineRpcContract("automation", {
  setEnabled: rpc.call(z.object({ id: z.string(), enabled: z.boolean() }), z.void()),
  trigger: rpc.call(
    z.object({ id: z.string(), payload: z.unknown().optional() }),
    z.object({ runId: z.string() }),
  ),
  cancelRun: rpc.call(z.object({ runId: z.string() }), z.boolean()),
  resetState: rpc.call(z.object({ id: z.string() }), z.void()),
  listRuns: rpc.call(
    z.object({
      automationId: z.string().optional(),
      status: z.string().optional(),
      beforeStartedAt: z.number().optional(),
      limit: z.number().int().min(1).max(200).optional(),
    }),
    z.array(z.custom<AutomationRunInfo>()),
  ),
});
