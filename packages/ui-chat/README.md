```ts
const ChatPanel: Component;
interface ChatPanelFocusHandle {
  focus(options?: { atEnd?: boolean }): void; // 聚焦输入框，atEnd 将光标移到草稿末尾
}

interface ChatMenuContext {
  readonly sessionId: string;
  readonly messages: readonly Message[];
  readonly message?: Message;
  readonly input?: UserMessage;
  readonly selection: string;
  readonly link?: string;
  readonly canEdit: boolean;
  readonly canReuse: boolean;
  readonly edit: () => void;
  readonly remove: () => Promise<void>;
  readonly openLink: () => void;
  readonly reuse: () => void;
  readonly selectAll: () => void;
}

class UiChatMenuService {
  readonly menu: Menu<ChatMenuContext, "queue" | "clipboard" | "links" | "prompt" | "turn" | "selection">; // Chat 面板消息与队列区的右键菜单
  openAnchor?: HookAnchor;
}
```
