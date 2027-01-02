import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { CompactionLiveStatusSchema } from "./variants.ts";

export const CompactionNoticeStateSyncContract = defineStateSyncContract("compaction-notice", {
  status: stateSync.value(CompactionLiveStatusSchema.nullable()),
});
