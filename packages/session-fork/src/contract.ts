import { brandedSchema } from "@harness/brand/zod";
import type { MessageId } from "@harness/llm";
import { defineRpcContract, rpc } from "@harness/rpc";
import type { SessionId } from "@harness/session-manager/types";
import { z } from "zod";

export const SessionForkRpcContract = defineRpcContract("sessionFork", {
  fork: rpc.call(
    z.strictObject({
      beforeMessageId: brandedSchema<MessageId>(z.string().min(1)).optional(),
      afterMessageId: brandedSchema<MessageId>(z.string().min(1)).optional(),
    }).refine(
      ({ beforeMessageId, afterMessageId }) => !(beforeMessageId && afterMessageId),
      { message: "Specify either beforeMessageId or afterMessageId, not both." },
    ).optional(),
    brandedSchema<SessionId>(z.string()),
  ),
});
