```ts
const ChatPanel: Component;
interface ChatPanelFocusHandle {
  focus(options?: { atEnd?: boolean }): void; // Focus input box; atEnd moves cursor to end of draft
}

interface ChatMenuContext {
  readonly sessionId: SessionId;
  readonly messages: readonly Message[];
  readonly message?: Message;
  readonly input?: UserMessage;
  readonly queueTurnActions?: readonly MenuAction[]; // actions for the entire queued turn containing this input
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
  readonly menu: Menu<ChatMenuContext, "queue" | "clipboard" | "links" | "prompt" | "turn" | "selection">; // Context menu for Chat panel message and queue areas
}
```
