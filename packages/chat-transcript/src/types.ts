import type { ChatRunEnd } from "@harness/chat-control/types";
import {
  type LlmChunk,
  type Message,
  MessageMeta,
  type ThinkingBlock,
  type ToolCallBlock,
  type ToolResultMessage,
} from "@harness/llm";
import type { ToolCallCaller } from "@harness/tool-call";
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

// Extensible variants: live session stream events
export abstract class ChatStreamEvent extends ExtensibleVariants {}

@variant("core:chat-transcript:event:message")
export class ChatMessageEvent extends ChatStreamEvent {
  declare readonly message: Message;
}

@variant("core:chat-transcript:event:chunk")
export class ChatChunkEvent extends ChatStreamEvent {
  declare readonly chunk: LlmChunk;
}

@variant("core:chat-transcript:event:reset-draft")
export class ChatResetDraftEvent extends ChatStreamEvent {}

@variant("core:chat-transcript:event:tool-start")
export class ChatToolStartEvent extends ChatStreamEvent {
  declare readonly call: ToolCallBlock;
  declare readonly caller: ToolCallCaller;
}

@variant("core:chat-transcript:event:tool-output")
export class ChatToolOutputEvent extends ChatStreamEvent {
  declare readonly id: string;
  declare readonly delta: string;
}

@variant("core:chat-transcript:event:tool-end")
export class ChatToolEndEvent extends ChatStreamEvent {
  declare readonly result: ToolResultMessage;
  declare readonly caller: ToolCallCaller;
}

@variant("core:chat-transcript:event:error")
export class ChatErrorEvent extends ChatStreamEvent {
  declare readonly message: string;
}

@variant("core:chat-transcript:event:run-end")
export class ChatRunEndEvent extends ChatStreamEvent {
  declare readonly end: ChatRunEnd;
}

export interface ChatMessagesPage {
  readonly messages: readonly SerializedVariant[];
  readonly nextBefore: number | null;
  readonly hasMore: boolean;
}

export interface ToolDiffLine {
  readonly type: "add" | "del" | "ctx";
  readonly text: string;
}

export interface ToolCallItem {
  readonly id: string;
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
  readonly children?: readonly ToolCallItem[];
}

export type ActivityItem =
  | {
      readonly kind: "thinking";
      readonly id: string;
      readonly text: string;
      readonly duration?: string;
      readonly streaming?: boolean;
      readonly block?: ThinkingBlock;
    }
  | {
      readonly kind: "tool";
      readonly id: string;
      readonly tool: ToolCallItem;
      readonly block?: ToolCallBlock;
    };
