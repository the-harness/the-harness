import {
  Message,
  MessageMeta,
  type ImageBlock,
  type MessageId,
  type ThinkingBlock,
  type ToolCallBlock,
  type ToolCallId,
  type ToolResultMessage,
} from "@harness/llm";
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

export const NoticeSeveritySchema = z.enum(["info", "success", "warning", "error"]);
export type NoticeSeverity = z.infer<typeof NoticeSeveritySchema>;

@variant("core:chat:notice")
export class NoticeMessage extends Message.withFields({
  text: z.string(),
  severity: NoticeSeveritySchema.optional(),
  triggersStep: z.boolean().default(false),
}) {}

// Extensible variants: live transcript events mirror the committed Context tail.
export abstract class ChatTranscriptEvent extends ExtensibleVariants {}

// The first frame of a subscription is a snapshot starting at `startIndex`; every later frame is
// the tail from `startIndex` on. Clients drop entries at or above `startIndex` before applying.
@variant("core:chat-transcript:event:update")
export class ChatTranscriptUpdate extends ChatTranscriptEvent.withFields({
  startIndex: z.number(),
  messages: z.array(z.custom<ChatTranscriptEventEntry>((v) => typeof v === "object" && v !== null)).readonly(),
  hasMore: z.boolean().optional(),
}) {}

export interface ToolDiffLine {
  readonly type: "add" | "del" | "ctx";
  readonly text: string;
}

export type ToolCallStatus = "running" | "ok" | "error";

export interface NestedToolCall {
  readonly call: ToolCallBlock;
  readonly result?: ToolResultMessage;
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
  readonly images?: readonly ImageBlock[];
  readonly added?: number;
  readonly removed?: number;
  readonly diff?: readonly ToolDiffLine[];
  readonly status?: ToolCallStatus;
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
      readonly block: ToolCallBlock;
      readonly result?: ToolResultMessage;
      readonly status?: ToolCallStatus;
    };
