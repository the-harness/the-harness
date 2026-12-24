import type { SessionId } from "@harness/session-manager/types";
import { defineUiSlot } from "@harness/ui-di";

// Extensible slot: contextual anchor items rendered below the brand header in an empty conversation
export const ChatEmptyContextSlot = defineUiSlot<{
  readonly sessionId: SessionId;
}>();
