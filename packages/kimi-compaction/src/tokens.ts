import { ContentMessage, TextBlock, extractText, type Message, type UserMessage } from "@harness/llm";

/** Kimi Code 的 token 估算：ASCII 每 4 字符 1 token，其余每字符 1 token，向上取整。 */
export function estimateTextTokens(text: string): number {
  let ascii = 0;
  let other = 0;
  for (const char of text) {
    if (char.codePointAt(0)! <= 0x7f) ascii += 1;
    else other += 1;
  }
  return Math.ceil(ascii / 4) + other;
}

export function estimateMessageTokens(message: Message): number {
  return message instanceof ContentMessage ? estimateTextTokens(extractText(message.content)) : 0;
}

function truncateTextToTokens(text: string, maxTokens: number): string {
  if (maxTokens <= 0) return "";
  let ascii = 0;
  let other = 0;
  let end = 0;
  for (const char of text) {
    if (char.codePointAt(0)! <= 0x7f) ascii += 1;
    else other += 1;
    if (Math.ceil(ascii / 4) + other > maxTokens) break;
    end += char.length;
  }
  return text.slice(0, end);
}

function truncateTextToTokensFromEnd(text: string, maxTokens: number): string {
  if (maxTokens <= 0) return "";
  let ascii = 0;
  let other = 0;
  let start = text.length;
  for (let index = text.length - 1; index >= 0; index -= 1) {
    let isAscii = false;
    const code = text.charCodeAt(index);
    if (code >= 0xdc00 && code <= 0xdfff && index > 0) {
      const high = text.charCodeAt(index - 1);
      if (high >= 0xd800 && high <= 0xdbff) index -= 1;
    } else {
      isAscii = code <= 0x7f;
    }
    if (isAscii) ascii += 1;
    else other += 1;
    if (Math.ceil(ascii / 4) + other > maxTokens) break;
    start = index;
  }
  return text.slice(start);
}

/** 截断只改文本块；harness 的消息没有 hook/skill 部件需要保留。 */
function replaceMessageText<T extends UserMessage>(message: T, text: string): T {
  const next = Object.create(Object.getPrototypeOf(message)) as T;
  Object.assign(next, message, { content: [TextBlock.create({ text })] });
  return next;
}

export function truncateMessageToTokens<T extends UserMessage>(message: T, maxTokens: number): T {
  return replaceMessageText(message, truncateTextToTokens(extractText(message.content), maxTokens));
}

export function truncateMessageToTokensFromEnd<T extends UserMessage>(
  message: T,
  maxTokens: number,
): T {
  return replaceMessageText(
    message,
    truncateTextToTokensFromEnd(extractText(message.content), maxTokens),
  );
}
