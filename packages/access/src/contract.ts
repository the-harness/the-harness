import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { AccessAuthority } from "./index.ts";

export const AccessStateSyncContract = defineStateSyncContract("access", {
  authority: stateSync.value(AccessAuthority.schema()),
});
