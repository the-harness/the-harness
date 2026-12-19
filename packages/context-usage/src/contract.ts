import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { ContextUsageSchema } from "./variants.ts";

export const ContextUsageStateSyncContract = defineStateSyncContract("contextUsage", {
  usage: stateSync.value(ContextUsageSchema.nullable()),
});
