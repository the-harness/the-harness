import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { z } from "zod";

export const ShareHostStateSyncContract = defineStateSyncContract("shareHost", {
  lanOrigin: stateSync.value(z.string().optional()),
});
