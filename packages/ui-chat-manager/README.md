```ts
// 可拓展接口：在会话的 UI Scope 中运行初始化贡献
interface UiChatManagerHooks {
  readonly setupChat: HookSlot<UiChatService>;
}

class UiChatManagerService {
  readonly hooks: UiChatManagerHooks;
  get(sessionId: string): UiChatService; // 获取或创建指定会话的 UiChatService 实例
  transcript(sessionId: string): UiChatTranscriptService; // 获取指定会话的 UiChatTranscriptService 实例
  composer(sessionId: string): UiComposerService; // 获取指定会话的 UiComposerService 实例
  slashCommands(sessionId: string): UiSlashCommandsService; // 获取指定会话的 UiSlashCommandsService 实例
  composerHistory(sessionId: string): UiComposerHistoryService; // 获取指定会话输入框的历史 prompt 浏览状态
  isRunning(sessionId?: string): boolean; // 不传参数时表示任意会话是否正在生成
  dispose(sessionId: string): void; // 中止并销毁指定会话的 UiChatService 实例
}
```
