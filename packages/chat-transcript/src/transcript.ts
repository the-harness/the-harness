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
import { NestedToolCallsField, type NestedToolCallEntry, type ToolCallItem } from "./types.ts";

export function getMessageText(message: Message): string {
  return message instanceof ContentMessage ? extractText(message.content) : "";
}

export function getMessageImages(message: UserMessage): readonly ImageBlock[] {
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

export function toToolCallItem(
  block: ToolCallBlock,
  result?: ToolResultMessage,
  liveOutput?: string,
  active?: boolean,
  liveNested?: ReadonlyMap<string, readonly NestedToolCallEntry[]>,
  liveOutputs?: ReadonlyMap<string, string>,
): ToolCallItem {
  const target = extractToolTarget(block.arguments);
  const output = result ? extractText(result.content) : liveOutput;
  const status = result
    ? result.isError
      ? "error"
      : "ok"
    : active
      ? "running"
      : undefined;
  const rawNested = result?.meta.get(NestedToolCallsField) ?? liveNested?.get(block.id);
  const children = rawNested
    ?.map((entry) => {
      const childCall = ContentBlock.deserialize(entry.call as never);
      if (!(childCall instanceof ToolCallBlock)) return undefined;
      const childResult =
        entry.result !== undefined ? Message.deserialize(entry.result as never) : undefined;
      const resolvedResult = childResult instanceof ToolResultMessage ? childResult : undefined;
      return toToolCallItem(
        childCall,
        resolvedResult,
        liveOutputs?.get(childCall.id),
        Boolean(active && !resolvedResult),
        liveNested,
        liveOutputs,
      );
    })
    .filter((item): item is ToolCallItem => item !== undefined);

  return {
    id: block.id,
    name: block.name,
    args: block.arguments || undefined,
    target,
    command: block.name === "bash" ? target : undefined,
    output,
    status,
    ...(children && children.length > 0 ? { children } : {}),
  };
}

export interface TranscriptEntry {
  readonly id: string;
  readonly message: Message;
  readonly steps?: readonly AssistantMessage[];
}

function isMergeableAssistantStep(message: AssistantMessage): boolean {
  const hasText = message.content.some((block) => block instanceof TextBlock && block.text.length > 0);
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
