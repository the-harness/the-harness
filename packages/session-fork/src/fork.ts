import { SupplementaryField } from "@harness/agent-loop";
import type { Context, ContextCursor } from "@harness/context";
import {
  AssistantMessage,
  ToolCallBlock,
  ToolResultMessage,
  UserMessage,
  type Message,
} from "@harness/llm";

export interface ForkTarget {
  readonly cursor: ContextCursor;
  readonly nextMessageId?: string;
}

export async function resolveForkTarget(
  context: Context,
  options: {
    readonly beforeMessageId?: string;
    readonly afterMessageId?: string;
    readonly runBefore?: number | null;
  },
): Promise<ForkTarget> {
  const { beforeMessageId, afterMessageId, runBefore } = options;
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
  return {
    cursor: {
      batchIndex: runBefore ?? context.pending.index,
      messageCount: 0,
    },
  };
}

async function findMessage(
  context: Context,
  matches: (message: Message) => boolean,
): Promise<{ readonly batchIndex: number; readonly messages: readonly Message[]; readonly index: number } | undefined> {
  const pendingIndex = context.pending.messages.findIndex(matches);
  if (pendingIndex !== -1) {
    return { batchIndex: context.pending.index, messages: context.pending.messages, index: pendingIndex };
  }
  for await (const { index: batchIndex, messages } of context.readBackward()) {
    const index = messages.findIndex(matches);
    if (index !== -1) return { batchIndex, messages, index };
  }
}

async function beforeUserInput(context: Context, id: string): Promise<ForkTarget | undefined> {
  const found = await findMessage(
    context,
    (message) => message instanceof UserMessage && message.id === id && message.meta.get(SupplementaryField) !== true,
  );
  if (!found) return undefined;
  return {
    cursor: { batchIndex: found.batchIndex, messageCount: found.index },
    nextMessageId: id,
  };
}

async function afterAssistantTurn(context: Context, id: string): Promise<ForkTarget | undefined> {
  const found = await findMessage(
    context,
    (message) => message instanceof AssistantMessage && message.id === id && message.meta.get(SupplementaryField) !== true,
  );
  if (!found) return undefined;

  const assistant = found.messages[found.index] as AssistantMessage;
  const pendingToolCalls = new Set(
    assistant.content
      .filter((block): block is ToolCallBlock => block instanceof ToolCallBlock)
      .map((block) => block.id),
  );
  let end = found.index + 1;
  while (end < found.messages.length && pendingToolCalls.size > 0) {
    const next = found.messages[end];
    if (!(next instanceof ToolResultMessage) || !pendingToolCalls.has(next.toolCallId)) break;
    pendingToolCalls.delete(next.toolCallId);
    end++;
  }
  if (pendingToolCalls.size > 0) {
    throw new Error("Wait for this turn to finish before forking.");
  }
  return {
    cursor: { batchIndex: found.batchIndex, messageCount: end },
    nextMessageId: found.messages[end]?.id,
  };
}
