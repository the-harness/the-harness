```ts
class UiSidechatFillService {
  getParentSessionId(sessionId: SessionId): SessionId | undefined; // Return parent session ID for a Sidechat
  getLastAssistantText(sessionId: SessionId): string | undefined; // Get text of the last completed assistant turn in Sidechat
  canFill(sessionId: SessionId, message: AssistantMessage): boolean; // Whether message is the fillable final assistant output of the current Sidechat
  fillToParent(sessionId: SessionId): boolean; // Append last assistant output to parent session composer and focus it
}

// @harness/ui-sidechat-fill/workbench
const useSidechatFillTurnButton: () => void; // Register fill button to ChatTurnActionsSlot
```
