import { brandedSchema } from "@harness/brand/zod";
import { defineRpcContract, rpc } from "@harness/rpc";
import type { SessionId } from "@harness/session-manager/types";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { z } from "zod";

export const SessionDigestStateSyncContract = defineStateSyncContract("session-digest", {
  digests: stateSync.record(z.record(z.string(), z.unknown())),
});

export const SessionDigestRpcContract = defineRpcContract("session-digest", {
  init: rpc.call(
    z.object({
      id: brandedSchema<SessionId>(z.string()),
      workspaceId: brandedSchema<WorkspaceId>(z.string()),
    }),
    z.void(),
  ),
  load: rpc.call(
    z.object({
      ids: z.array(brandedSchema<SessionId>(z.string())),
    }),
    z.record(z.string(), z.record(z.string(), z.unknown())),
  ),
});
