import { brandedSchema } from "@harness/brand/zod";
import type { MessageId } from "@harness/llm";
import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import type { SerializedVariant } from "@harness/variants";
import { z } from "zod";

export const ChatRewindRpcContract = defineRpcContract("chatRewind", {
  rewind: rpc.call(
    z.strictObject({
      messageId: brandedSchema<MessageId>(z.string().min(1)),
    }),
    z.strictObject({
      message: z.custom<SerializedVariant>(),
    }),
  ),
});

export const ChatRewindStateSyncContract = defineStateSyncContract("chatRewind", {
  available: stateSync.value(z.boolean()),
});
