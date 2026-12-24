import type { Context } from "@harness/context";
import {
  AssistantMessage,
  ToolCallBlock,
  ToolResultMessage,
  UserMessage,
  type Message,
  type MessageId,
} from "@harness/llm";

export interface ForkTarget {
  readonly index: number;
  readonly nextMessageId?: MessageId;
}

export async function resolveForkTarget(
  context: Context,
  options: {
    readonly beforeMessageId?: MessageId;
    readonly afterMessageId?: MessageId;
  },
): Promise<ForkTarget> {
  const { beforeMessageId, afterMessageId } = options;
  if (beforeMessageId !== undefined && afterMessageId !== undefined) {
    throw new Error("Specify either beforeMessageId or afterMessageId, not both.");
  }
  if (beforeMessageId !== undefined) {
    const target = await beforeUserInput(context, beforeMessageId);
    if (!target) throw new Error("The selected user message is no longer available to fork.");
    return target;
  }
  if (afterMessageId !== undefined) {
    const target = await afterAssistantTurn(context, afterMessageId);
    if (!target) throw new Error("The selected turn is no longer available to fork.");
    return target;
  }
  return { index: context.length };
}

function pendingEntries(
  context: Context,
): Array<{ readonly index: number; readonly message: Message }> {
  const entries: Array<{ readonly index: number; readonly message: Message }> = [];
  let offset = 0;
  for (const message of context.pending) {
    entries.push({ index: context.length + offset, message });
    offset++;
  }
  return entries;
}

async function findMessage(
  context: Context,
  matches: (message: Message) => boolean,
): Promise<{ readonly index: number; readonly message: Message } | undefined> {
  const pending = pendingEntries(context).find(({ message }) => matches(message));
  if (pending !== undefined) return pending;
  for await (const entry of context.readBackward()) {
    if (matches(entry.message)) return entry;
  }
}

async function beforeUserInput(context: Context, id: MessageId): Promise<ForkTarget | undefined> {
  const found = await findMessage(
    context,
    (message) =>
      message instanceof UserMessage &&
      message.id === id &&
      message.triggersStep,
  );
  if (!found) return undefined;
  return {
    index: found.index,
    nextMessageId: id,
  };
}

async function afterAssistantTurn(context: Context, id: MessageId): Promise<ForkTarget | undefined> {
  const after: Array<{ readonly index: number; readonly message: Message }> = [];
  const pending = pendingEntries(context);
  for (let i = pending.length - 1; i >= 0; i--) {
    const entry = pending[i]!;
    if (entry.message instanceof AssistantMessage && entry.message.id === id) {
      return finishAssistantTurn(entry.index, entry.message, after.reverse());
    }
    after.push(entry);
  }
  for await (const entry of context.readBackward()) {
    if (entry.message instanceof AssistantMessage && entry.message.id === id) {
      return finishAssistantTurn(entry.index, entry.message, after.reverse());
    }
    after.push(entry);
  }
  return undefined;
}

function finishAssistantTurn(
  assistantIndex: number,
  assistant: AssistantMessage,
  following: readonly { readonly index: number; readonly message: Message }[],
): ForkTarget {
  const pendingToolCalls = new Set(
    assistant.content
      .filter((block): block is ToolCallBlock => block instanceof ToolCallBlock)
      .map((block) => block.id),
  );
  let consumed = 0;
  while (consumed < following.length && pendingToolCalls.size > 0) {
    const next = following[consumed]!.message;
    if (!(next instanceof ToolResultMessage) || !pendingToolCalls.has(next.toolCallId)) break;
    pendingToolCalls.delete(next.toolCallId);
    consumed++;
  }
  if (pendingToolCalls.size > 0) {
    throw new Error("Wait for this turn to finish before forking.");
  }
  return {
    index: assistantIndex + 1 + consumed,
    nextMessageId: following[consumed]?.message.id,
  };
}
