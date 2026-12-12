import type { AssistantMessage, ContentBlock, Message } from "@harness/llm";
import type { SessionId } from "@harness/session-manager/types";
import { defineUiSlot } from "@harness/ui-workbench";
import type { ToolCallItem } from "./types.ts";

export const ChatMessageSlot = defineUiSlot<{ readonly message: Message }>();
export const ChatBlockSlot = defineUiSlot<{
  readonly block: ContentBlock;
  readonly message: AssistantMessage;
  readonly streaming?: boolean;
}>();
export const ChatToolCallSlot = defineUiSlot<{
  readonly tool: ToolCallItem;
  readonly sessionId?: SessionId;
}>();
export const ChatTurnActionsSlot = defineUiSlot<{
  readonly message: AssistantMessage;
  readonly sessionId?: SessionId;
}>();
