import { brandedSchema } from "@harness/brand/zod";
import { defineRpcContract, rpc } from "@harness/rpc";
import type { SessionId } from "@harness/session-manager/types";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { z } from "zod";

export const SessionDraftStateSyncContract = defineStateSyncContract("session-draft", {
  drafts: stateSync.record(z.union([brandedSchema<WorkspaceId>(z.string()), z.null()])),
});

export const SessionDraftRpcContract = defineRpcContract("session-draft", {
  mark: rpc.call(
    z.object({
      id: brandedSchema<SessionId>(z.string()),
      workspaceId: brandedSchema<WorkspaceId>(z.string()).optional(),
    }),
    z.void(),
  ),
  undraft: rpc.call(z.object({ id: brandedSchema<SessionId>(z.string()) }), z.void()),
});
