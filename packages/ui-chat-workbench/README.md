```ts
class ChatTabDescriptor extends TabDescriptor {
  readonly sessionId: string;
  readonly title?: string;
  readonly sidechat?: boolean;
}

function openChatTab(tabs: UiTabsService, rootSessions: UiSessionsService, session: { id: string; title?: string; sidechat?: boolean }, options?: OpenTabOptions): void;
function createModelMenu(selection: Pick<SessionModelSelection, "models" | "model">): Menu<void, "models">; // 使用传入的模型选择视图生成菜单
function useChatWorkbench(): void; // 注册 Chat 面板、Tab 渲染与欢迎页
```
