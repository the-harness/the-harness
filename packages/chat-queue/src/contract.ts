import { MessageMeta, UserMessage } from "@harness/llm";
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
  const next = UserMessage.create({
    id: message.id,
    meta: new MessageMeta(message.meta),
    content: [...message.content],
  });
  next.meta.set(TurnGroupField, turnGroup);
  return next;
}

export const QueueTargetSchema = z.enum(["pending", "queue"]);
export type QueueTarget = z.infer<typeof QueueTargetSchema>;

export const ChatQueueRpcContract = defineRpcContract("chatQueue", {
  push: rpc.call(
    z.object({ target: QueueTargetSchema, messages: z.array(UserMessage.schema()) }),
    z.boolean(),
  ),
  update: rpc.call(
    z.object({ target: QueueTargetSchema, id: z.string(), message: UserMessage.schema() }),
    z.boolean(),
  ),
  remove: rpc.call(z.object({ target: QueueTargetSchema, id: z.string() }), z.boolean()),
  move: rpc.call(
    z.object({
      from: QueueTargetSchema,
      to: QueueTargetSchema,
      ids: z.array(z.string()),
      beforeId: z.string().nullable(),
      turnGroup: z.string().optional(),
    }),
    z.boolean(),
  ),
});

export const ChatQueueStateSyncContract = defineStateSyncContract("chatQueue", {
  pending: stateSync.array(UserMessage.schema()),
  queue: stateSync.array(UserMessage.schema()),
});
