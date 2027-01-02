import type {
  AssistantMessage,
  ContentBlock,
  Message,
  ToolCallBlock,
  ToolResultMessage,
  UserMessage,
} from "@harness/llm";
import type { SessionId } from "@harness/session-manager/types";
import { defineUiSlot } from "@harness/ui-di";
import type { ToolCallStatus } from "./types.ts";

export const ChatMessageSlot = defineUiSlot<{ readonly message: Message }>();
export const ChatBlockSlot = defineUiSlot<{
  readonly block: ContentBlock;
  readonly message: AssistantMessage;
}>();
export const ChatInlineBlockSlot = defineUiSlot<{
  readonly block: ContentBlock;
  readonly sessionId?: SessionId;
}>();
export const ChatToolCallSlot = defineUiSlot<{
  readonly call: ToolCallBlock;
  readonly result?: ToolResultMessage;
  readonly status?: ToolCallStatus;
  readonly sessionId?: SessionId;
}>();
export const ChatPromptActionsSlot = defineUiSlot<{
  readonly message: UserMessage;
  readonly sessionId?: SessionId;
}>();
export const ChatTurnActionsSlot = defineUiSlot<{
  readonly message: AssistantMessage;
  readonly sessionId?: SessionId;
}>();
export const ChatTranscriptTailSlot = defineUiSlot<{
  readonly sessionId: SessionId;
}>();
