import {
  AssistantMessage,
  extractText,
  MessageMeta,
  TextBlock,
  ToolResultMessage,
  UserMessage,
  type Message,
} from "./message.ts";
import type { LlmRequest } from "./types.ts";

function toToolReminderMessage(message: ToolResultMessage): UserMessage {
  const body = extractText(message.content).trim();
  const header = `Tool update from ${message.toolName} (call_id: ${message.toolCallId}):`;
  const text =
    body.length > 0
      ? `<system-reminder>${header}\n${body}</system-reminder>`
      : `<system-reminder>${header}</system-reminder>`;
  return UserMessage.create({
    id: message.id,
    content: [TextBlock.create({ text })],
    meta: new MessageMeta(message.meta),
    triggersStep: false,
  });
}

// Non-async providers require a single tool_result per toolCallId; extra pending updates become <system-reminder> user messages.
export function projectPendingToolResults<T extends LlmRequest>(
  request: T,
  supportsAsyncTools: boolean,
): T {
  if (supportsAsyncTools) return request;

  const seenCounts = new Map<string, number>();
  let hasDuplicate = false;
  for (const msg of request.messages) {
    if (!(msg instanceof ToolResultMessage)) continue;
    const count = (seenCounts.get(msg.toolCallId) ?? 0) + 1;
    seenCounts.set(msg.toolCallId, count);
    if (count > 1) {
      hasDuplicate = true;
      break;
    }
  }
  if (!hasDuplicate) return request;

  const keptIndexByCallId = new Map<string, number>();
  const closedByTurn = new Set<string>();
  const seenFirst = new Set<string>();
  for (let i = 0; i < request.messages.length; i++) {
    const msg = request.messages[i]!;
    if (msg instanceof AssistantMessage || msg instanceof UserMessage) {
      for (const callId of seenFirst) closedByTurn.add(callId);
      continue;
    }
    if (!(msg instanceof ToolResultMessage)) continue;
    const callId = msg.toolCallId;
    if (!seenFirst.has(callId)) {
      seenFirst.add(callId);
      keptIndexByCallId.set(callId, i);
    } else if (!closedByTurn.has(callId) && msg.pending !== true) {
      keptIndexByCallId.set(callId, i);
    }
  }

  const deferredRemindersByKeptIndex = new Map<number, UserMessage[]>();
  const result: Message[] = [];
  for (let i = 0; i < request.messages.length; i++) {
    const msg = request.messages[i]!;
    if (!(msg instanceof ToolResultMessage)) {
      result.push(msg);
      continue;
    }
    const keptIdx = keptIndexByCallId.get(msg.toolCallId);
    if (keptIdx === i) {
      result.push(msg);
      const deferred = deferredRemindersByKeptIndex.get(i);
      if (deferred) {
        result.push(...deferred);
        deferredRemindersByKeptIndex.delete(i);
      }
    } else if (keptIdx !== undefined && i < keptIdx) {
      const list = deferredRemindersByKeptIndex.get(keptIdx) ?? [];
      list.push(toToolReminderMessage(msg));
      deferredRemindersByKeptIndex.set(keptIdx, list);
    } else {
      result.push(toToolReminderMessage(msg));
    }
  }

  return { ...request, messages: result };
}
