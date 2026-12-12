import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { z } from "zod";

export const ToolCallRpcContract = defineRpcContract("toolCall", {
  release: rpc.call(z.object({ callId: z.string() }), z.boolean()),
});

export const ToolCallStateSyncContract = defineStateSyncContract("toolCall", {
  releasableCallIds: stateSync.value(z.array(z.string())),
});
