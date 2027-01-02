```ts
const useChatRewindRpcHandlers: () => void; // @harness/chat-rewind/setups: register chat rewind RPC and state-sync handlers in a session scope

class ChatRewindService {
  rewind(options: ChatRewindOptions): Promise<UserMessage>; // stop active run, clear queued messages and the stop record, rewind context before target message, and return the rewound user message
}

// @harness/chat-rewind/types
interface ChatRewindOptions {
  readonly messageId: MessageId; // target user message to rewind before
}

interface ChatRewindResult {
  readonly message: SerializedVariant; // serialized rewound UserMessage
}

// @harness/chat-rewind/contract
const ChatRewindRpcContract: RpcContract<{ // Namespace "chatRewind"
  rewind: ChatRewindOptions => ChatRewindResult;
}>;
const ChatRewindStateSyncContract: StateSyncContract<{ // Namespace "chatRewind"
  available: SyncedValue<boolean>;
}>;
```

```ts
// @harness/chat-rewind/ui
class UiChatRewindService {
  isEnabled(sessionId: SessionId): boolean; // reactive check whether rewind is enabled for session
  rewind(sessionId: SessionId, options: ChatRewindOptions): Promise<boolean>; // rewind session before message and populate composer draft
  buildPromptMenuItems(params: { readonly sessionId: SessionId; readonly message: Message; readonly input?: boolean }, items: readonly MenuAction[]): MenuAction[]; // contribute rewind-and-edit menu item
  registerForChat(sessionId: SessionId): void; // register rewind RPC and state-sync client in current chat Scope
}

// @harness/chat-rewind/workbench
const useChatRewindPromptButton: () => void; // contribute rewind button to ChatPromptActionsSlot
const useChatRewindPromptMenu: () => void; // contribute rewind menu item to prompt context menu
const useChatRewindChatSetup: () => void; // register chat rewind client in each chat Scope
```
