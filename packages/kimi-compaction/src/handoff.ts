import { SupplementaryField } from "@harness/agent-loop";
import { TextBlock, UserMessage, extractText, type LlmUsage, type Message } from "@harness/llm";
import { KIMI_SUMMARY_PREFIX } from "./instructions.ts";
import {
  KimiCompactionContinuationMessage,
  KimiCompactionElisionMessage,
  KimiCompactionSummaryMessage,
} from "./messages.ts";
import {
  estimateMessageTokens,
  truncateMessageToTokens,
  truncateMessageToTokensFromEnd,
} from "./tokens.ts";

export const COMPACT_USER_MESSAGE_MAX_TOKENS = 20_000;
export const COMPACT_USER_MESSAGE_HEAD_TOKENS = 2_000;

export interface UserMessageSelection<T extends UserMessage> {
  readonly head: readonly T[];
  readonly tail: readonly T[];
  readonly elided: boolean;
  readonly omittedTokens: number;
}

export function isRealUserInput(message: Message): message is UserMessage {
  if (!(message instanceof UserMessage)) return false;
  if (message.meta.get(SupplementaryField) === true) return false;
  return !(
    message instanceof KimiCompactionSummaryMessage ||
    message instanceof KimiCompactionContinuationMessage ||
    message instanceof KimiCompactionElisionMessage
  );
}

export function collectUserMessages(messages: readonly Message[]): UserMessage[] {
  return messages.filter(isRealUserInput);
}

/** Kimi Code retention strategy: fill most recent messages first, then use remaining budget for oldest head messages. */
export function selectUserMessages(
  messages: readonly UserMessage[],
  maxTokens: number = COMPACT_USER_MESSAGE_MAX_TOKENS,
  headTokens: number = COMPACT_USER_MESSAGE_HEAD_TOKENS,
): UserMessageSelection<UserMessage> {
  let totalTokens = 0;
  for (const message of messages) totalTokens += estimateMessageTokens(message);
  if (totalTokens <= maxTokens) {
    return { head: [], tail: messages, elided: false, omittedTokens: 0 };
  }

  const headBudget = Math.min(Math.max(headTokens, 0), maxTokens);
  let tailRemaining = maxTokens - headBudget;
  const tail: UserMessage[] = [];
  let headEndExclusive = messages.length;
  let tailBoundaryDroppedPrefix: UserMessage | undefined;

  for (let index = messages.length - 1; index >= 0 && tailRemaining > 0; index -= 1) {
    const message = messages[index]!;
    const tokens = estimateMessageTokens(message);
    if (tokens <= tailRemaining) {
      tail.push(message);
      tailRemaining -= tokens;
      headEndExclusive = index;
      continue;
    }
    const fullText = extractText(message.content);
    const keptSuffix = truncateMessageToTokensFromEnd(message, tailRemaining);
    tail.push(keptSuffix);
    headEndExclusive = index;
    const droppedPrefix = fullText.slice(
      0,
      fullText.length - extractText(keptSuffix.content).length,
    );
    if (droppedPrefix.length > 0) {
      const replaced = Object.create(Object.getPrototypeOf(message)) as UserMessage;
      Object.assign(replaced, message, { content: [TextBlock.create({ text: droppedPrefix })] });
      tailBoundaryDroppedPrefix = replaced;
    }
    break;
  }
  tail.reverse();

  const headCandidates = messages.slice(0, headEndExclusive);
  if (tailBoundaryDroppedPrefix !== undefined) headCandidates.push(tailBoundaryDroppedPrefix);
  const head: UserMessage[] = [];
  let headRemaining = headBudget;
  for (const message of headCandidates) {
    if (headRemaining <= 0) break;
    const tokens = estimateMessageTokens(message);
    if (tokens <= headRemaining) {
      head.push(message);
      headRemaining -= tokens;
      continue;
    }
    head.push(truncateMessageToTokens(message, headRemaining));
    break;
  }

  let keptTokens = 0;
  for (const message of head) keptTokens += estimateMessageTokens(message);
  for (const message of tail) keptTokens += estimateMessageTokens(message);
  return { head, tail, elided: true, omittedTokens: Math.max(0, totalTokens - keptTokens) };
}

export function wrapSystemReminder(content: string): string {
  return `<system-reminder>\n${content.trim()}\n</system-reminder>`;
}

export function buildSummaryText(summary: string): string {
  const suffix = summary.trim();
  return `${KIMI_SUMMARY_PREFIX.trimEnd()}\n${suffix.length > 0 ? suffix : "(no summary available)"}`;
}

export function createElisionMessage(omittedTokens: number): KimiCompactionElisionMessage {
  return KimiCompactionElisionMessage.create({
    content: [
      TextBlock.create({
        text: wrapSystemReminder(
          `Some of this conversation's user messages were omitted here during compaction: the messages above this note are the oldest user input, the messages below are the most recent, and roughly ${String(omittedTokens)} tokens in between were dropped. The omitted content is covered by the compaction summary at the end of the conversation.`,
        ),
      }),
    ],
  });
}

export function createContinuationMessage(): KimiCompactionContinuationMessage {
  return KimiCompactionContinuationMessage.create({
    content: [
      TextBlock.create({
        text: wrapSystemReminder(
          "Context compaction is complete — continue the work that was in progress when it began.",
        ),
      }),
    ],
  });
}

export function createSummaryMessage(options: {
  readonly from: number;
  readonly to: number;
  readonly text: string;
  readonly summary?: string;
  readonly usage?: LlmUsage;
}): KimiCompactionSummaryMessage {
  return KimiCompactionSummaryMessage.create({
    from: options.from,
    to: options.to,
    summary: options.summary,
    usage: options.usage,
    content: [TextBlock.create({ text: options.text })],
  });
}
