```ts
// @harness/chat-outline/setups
const useChatOutlineRpcHandlers: () => void; // registers ChatOutlineRpcContract in a non-draft session scope

class ChatOutlineService {
  loadTurnOutline(): Promise<readonly ChatTurnOutlineEntry[]>; // lazily reads committed user-turn IDs and text summaries
}

// ./types
interface ChatTurnOutlineEntry {
  readonly id: MessageId;
  readonly label: string;
}

// ./ui
class UiChatOutlineService {
  loadTurnOutline(): Promise<readonly ChatTurnOutlineEntry[]>; // reads turn summaries when the outline opens
}

const ConversationOutlinePanel: Component;

// ./workbench
const useConversationOutlinePanel: () => void; // Register right-sidebar conversation outline panel and per-session UiChatOutlineService
```
