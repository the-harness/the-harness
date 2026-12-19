import { brandedSchema } from "@harness/brand/zod";
import type { ToolCallId } from "@harness/llm";
import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { z } from "zod";

export const ToolCallRpcContract = defineRpcContract("toolCall", {
  release: rpc.call(z.object({ callId: brandedSchema<ToolCallId>(z.string()) }), z.boolean()),
});

export const ToolCallStateSyncContract = defineStateSyncContract("toolCall", {
  releasableCallIds: stateSync.value(z.array(brandedSchema<ToolCallId>(z.string()))),
});
