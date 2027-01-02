import { brandedSchema } from "@harness/brand/zod";
import { MessageMeta, UserMessage, type MessageId } from "@harness/llm";
import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { z } from "zod";

// Field name predates the move from chat-session and is already stored with messages.
export const TurnGroupField = MessageMeta.defineField("core:ui-chat:turn-group", z.string());

export function getPendingTurnGroup(message: UserMessage): string {
  return message.meta.get(TurnGroupField) ?? message.id;
}

export function withTurnGroup(message: UserMessage, turnGroup: string): UserMessage {
  if (getPendingTurnGroup(message) === turnGroup) return message;
  // TODO: return a cloned message instead of mutating meta in place.
  message.meta.set(TurnGroupField, turnGroup);
  return message;
}

export const QueueTargetSchema = z.enum(["pending", "queue"]);
export type QueueTarget = z.infer<typeof QueueTargetSchema>;

export const ChatQueueRpcContract = defineRpcContract("chatQueue", {
  submit: rpc.call(
    z.object({
      messages: z.array(UserMessage.schema()).optional(),
      steer: z.boolean().optional(),
    }),
    z.boolean(),
  ),
  push: rpc.call(
    z.object({ target: QueueTargetSchema, messages: z.array(UserMessage.schema()) }),
    z.boolean(),
  ),
  update: rpc.call(
    z.object({
      target: QueueTargetSchema,
      id: brandedSchema<MessageId>(z.string()),
      message: UserMessage.schema(),
    }),
    z.boolean(),
  ),
  remove: rpc.call(
    z.object({ target: QueueTargetSchema, id: brandedSchema<MessageId>(z.string()) }),
    z.boolean(),
  ),
  move: rpc.call(
    z.object({
      from: QueueTargetSchema,
      to: QueueTargetSchema,
      ids: z.array(brandedSchema<MessageId>(z.string())),
      beforeId: brandedSchema<MessageId>(z.string()).nullable(),
      turnGroup: z.string().optional(),
    }),
    z.boolean(),
  ),
});

export const ChatQueueStateSyncContract = defineStateSyncContract("chatQueue", {
  pending: stateSync.array(UserMessage.schema()),
  queue: stateSync.array(UserMessage.schema()),
});
