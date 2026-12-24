import { brandedSchema } from "@harness/brand/zod";
import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { z } from "zod";

export const SessionInstructionsRpcContract = defineRpcContract("sessionInstructions", {
  set: rpc.call(
    z.object({ workspaceId: brandedSchema<WorkspaceId>(z.string()), instructions: z.string() }),
    z.void(),
  ),
});

export const SessionInstructionsStateSyncContract = defineStateSyncContract("sessionInstructions", {
  instructions: stateSync.value(z.record(z.string(), z.string())),
});
