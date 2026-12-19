import type { Message, MessageId, ThinkingBlock, ToolCallBlock, ToolCallId } from "@harness/llm";
import { MessageMeta } from "@harness/llm";
import type { SerializedVariant } from "@harness/variants";
import { ExtensibleVariants, variant } from "@harness/variants";
import { z } from "zod";

// Field names predate the split from ui-chat and are already stored with messages.
export const ChatDurationField = MessageMeta.defineField("core:ui-chat:duration-ms", z.number());
export const ChatTimestampField = MessageMeta.defineField("core:ui-chat:timestamp", z.number());

const NestedToolCallEntrySchema = z.object({
  call: z.unknown(),
  result: z.unknown().optional(),
});
export type NestedToolCallEntry = z.infer<typeof NestedToolCallEntrySchema>;
export const NestedToolCallsField = MessageMeta.defineField(
  "core:chat-transcript:nested-tool-calls",
  z.array(NestedToolCallEntrySchema).readonly(),
);

// A committed message with its position in the Context timeline; supplementary messages are omitted.
export interface ChatTranscriptEntry {
  readonly index: number;
  readonly message: SerializedVariant;
}

export interface ChatMessagesPage {
  readonly startIndex: number;
  readonly entries: readonly ChatTranscriptEntry[];
  readonly nextBefore: number | null;
  readonly hasMore: boolean;
}

export interface ChatTranscriptEventEntry {
  readonly index: number;
  readonly message: Message;
}

// Extensible variants: live transcript events mirror the committed Context tail.
export abstract class ChatTranscriptEvent extends ExtensibleVariants {}

// The first frame of a subscription is a snapshot starting at `startIndex`; every later frame is
// the tail from `startIndex` on. Clients drop entries at or above `startIndex` before applying.
@variant("core:chat-transcript:event:update")
export class ChatTranscriptUpdate extends ChatTranscriptEvent {
  declare readonly startIndex: number;
  declare readonly messages: readonly ChatTranscriptEventEntry[];
}

export interface ToolDiffLine {
  readonly type: "add" | "del" | "ctx";
  readonly text: string;
}

export interface ToolCallItem {
  readonly id: ToolCallId;
  readonly name: string;
  readonly title?: string;
  readonly args?: string;
  readonly target?: string;
  readonly range?: string;
  readonly command?: string;
  readonly output?: string;
  readonly added?: number;
  readonly removed?: number;
  readonly diff?: readonly ToolDiffLine[];
  readonly status?: "running" | "ok" | "error";
  readonly duration?: string;
  readonly meta?: MessageMeta;
  readonly children?: readonly ToolCallItem[];
}

export type ActivityItem =
  | {
      readonly kind: "thinking";
      readonly id: string;
      readonly text: string;
      readonly duration?: string;
      readonly block?: ThinkingBlock;
    }
  | {
      readonly kind: "tool";
      readonly id: string;
      readonly tool: ToolCallItem;
      readonly block?: ToolCallBlock;
    };

export interface ChatTurnOutlineEntry {
  readonly id: MessageId;
  readonly label: string;
}
