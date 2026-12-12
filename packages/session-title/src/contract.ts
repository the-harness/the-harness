import { brandedSchema } from "@harness/brand/zod";
import { defineRpcContract, rpc } from "@harness/rpc";
import type { SessionId } from "@harness/session-manager/types";
import { z } from "zod";

export const SessionTitleRpcContract = defineRpcContract("session-title", {
  rename: rpc.call(
    z.object({ id: brandedSchema<SessionId>(z.string()), title: z.string() }),
    z.void(),
  ),
});
