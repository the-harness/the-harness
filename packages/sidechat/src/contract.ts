import { defineRpcContract, rpc } from "@harness/rpc";
import { z } from "zod";

export const SidechatRpcContract = defineRpcContract("sidechat", {
  create: rpc.call(
    z.strictObject({
      beforeMessageId: z.string().min(1).optional(),
      afterMessageId: z.string().min(1).optional(),
    }).refine(
      ({ beforeMessageId, afterMessageId }) => !(beforeMessageId && afterMessageId),
      { message: "Specify either beforeMessageId or afterMessageId, not both." },
    ),
    z.string(),
  ),
});
