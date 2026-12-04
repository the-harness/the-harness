```ts
class UiSidechatFillService {
  getParentSessionId(sessionId: string): string | undefined; // 返回 Sidechat 对应的父会话 ID
  getLastAssistantText(sessionId: string): string | undefined; // 获取 Sidechat 最后一条已完成助手回合的文本
  canFill(sessionId: string, message: AssistantMessage): boolean; // 判断该消息是否为当前 Sidechat 可填充的最后一条助手输出
  fillToParent(sessionId: string): boolean; // 将最后一条助手输出追加到父会话输入框并自动聚焦
}

// @harness/ui-sidechat-fill/workbench
function useSidechatFillWorkbench(): void; // 提供 UiSidechatFillService 并向 ChatTurnActionsSlot 注册填充按钮
```
