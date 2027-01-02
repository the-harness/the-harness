import {
  AssistantMessage,
  ContentBlock,
  ContentMessage,
  extractText,
  ImageBlock,
  Message,
  TextBlock,
  ToolCallBlock,
  ToolResultMessage,
  UserMessage,
} from "@harness/llm";
import { NestedToolCallsField, type NestedToolCall, type ToolCallItem, type ToolCallStatus } from "./types.ts";

export function getMessageText(message: Message): string {
  return message instanceof ContentMessage ? extractText(message.content) : "";
}

export function getMessageImages(message: UserMessage | ToolResultMessage): readonly ImageBlock[] {
  return message.content.filter(
    (block): block is ImageBlock =>
      block instanceof ImageBlock && Boolean(block.fileId || block.data || block.url),
  );
}

export function extractToolTarget(rawArgs: string): string | undefined {
  try {
    const parsed = JSON.parse(rawArgs) as Record<string, unknown>;
    for (const key of ["path", "Path", "file_path", "command", "CommandLine", "cmd"]) {
      if (typeof parsed[key] === "string") return parsed[key];
    }
  } catch {
    // Partial or non-JSON arguments fall back to omitting target.
  }
  return undefined;
}

export function getToolCallStatus(
  result?: ToolResultMessage,
  streaming?: boolean,
): ToolCallStatus | undefined {
  if (result) return result.pending ? "running" : result.isError ? "error" : "ok";
  return streaming ? "running" : undefined;
}

export function getNestedToolCalls(result?: ToolResultMessage): readonly NestedToolCall[] {
  const rawNested = result?.meta.get(NestedToolCallsField);
  if (!rawNested?.length) return [];
  const entries: NestedToolCall[] = [];
  for (const entry of rawNested) {
    const childCall = ContentBlock.deserialize(entry.call as never);
    if (!(childCall instanceof ToolCallBlock)) continue;
    const childResult =
      entry.result !== undefined ? Message.deserialize(entry.result as never) : undefined;
    entries.push({
      call: childCall,
      result: childResult instanceof ToolResultMessage ? childResult : undefined,
    });
  }
  return entries;
}

export function toToolCallItem(
  block: ToolCallBlock,
  result?: ToolResultMessage,
  options?: { readonly streaming?: boolean; readonly status?: ToolCallStatus },
): ToolCallItem {
  const target = extractToolTarget(block.arguments);
  const output = result ? extractText(result.content) : undefined;
  const images = result && getMessageImages(result);
  const status = options?.status ?? getToolCallStatus(result, options?.streaming);
  const children = getNestedToolCalls(result).map((entry) =>
    toToolCallItem(entry.call, entry.result),
  );

  return {
    id: block.id,
    name: block.name,
    args: block.arguments || undefined,
    target,
    command: block.name === "bash" ? target : undefined,
    output,
    ...(images?.length ? { images } : {}),
    status,
    ...(result ? { meta: result.meta } : {}),
    ...(children.length > 0 ? { children } : {}),
  };
}

export interface TranscriptEntry {
  readonly id: string;
  readonly message: Message;
  readonly steps?: readonly AssistantMessage[];
}

function isMergeableAssistantStep(message: AssistantMessage): boolean {
  const hasText = message.content.some(
    (block) => block instanceof TextBlock && block.text.length > 0,
  );
  if (hasText) return false;
  return message.content.some((block) => !(block instanceof TextBlock));
}

// Groups consecutive tool-only assistant steps into the following step for display,
// keeping stable keys while streamed drafts transition into stored messages.
export function groupTranscriptMessages(messages: readonly Message[]): TranscriptEntry[] {
  const entries: TranscriptEntry[] = [];
  let anchor: string | undefined;
  let replies = 0;

  for (const message of messages) {
    if (message instanceof ToolResultMessage) continue;
    if (message instanceof UserMessage) {
      entries.push({ id: message.id, message });
      anchor = message.id;
      replies = 0;
      continue;
    }
    if (!(message instanceof AssistantMessage)) {
      entries.push({ id: message.id, message });
      continue;
    }

    anchor ??= message.id;
    const previous = entries.at(-1);
    if (previous?.steps && isMergeableAssistantStep(previous.message as AssistantMessage)) {
      entries[entries.length - 1] = {
        id: previous.id,
        message,
        steps: [...previous.steps, message],
      };
    } else {
      entries.push({
        id: `${anchor}:reply-${replies++}`,
        message,
        steps: [message],
      });
    }
  }
  return entries;
}
