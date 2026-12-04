# @harness/ui-session-launcher

```ts
export interface LaunchSessionOptions {
  readonly prompt: string;
  readonly workspaceId?: string;
  readonly title?: string;
  readonly send?: boolean;
  readonly focus?: boolean;
}

export class UiSessionLauncherService {
  readonly primaryChat: ShallowRef<{ focus(options?: { atEnd?: boolean }): void } | null>; // 主聊天面板的组件引用
  focusComposer(id: string): void; // 会话切换后，若用户仍停在触发位置则聚焦输入框
  openDraft(workspaceId?: string): string; // 打开并聚焦工作区草稿，复用已有草稿
  launch(options: LaunchSessionOptions): string; // 创建新会话并预填提示词，默认切到 chat 并聚焦输入框（send 为 true 时直接发送）
}
```
