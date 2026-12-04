import { defineRpcContract, rpc } from "@harness/rpc";
import { WorkspaceSchema } from "@harness/workspace-catalog/types";
import { z } from "zod";

export const ScratchWorkspaceRpcContract = defineRpcContract("scratch-workspace", {
  ensure: rpc.call(z.void(), WorkspaceSchema),
});
