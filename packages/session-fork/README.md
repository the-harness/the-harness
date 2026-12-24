```ts
const useSessionForkRpcHandlers: () => void; // Register session fork RPC handlers in a non-draft session scope

class SessionForkService {
  fork(options?: ForkSessionOptions): Promise<SessionId>; // Fork an independent session from current position or message boundary; returns new session ID
}

interface ForkSessionOptions extends SessionForkOptions {
  readonly beforeCreate?: (digest: SessionDigest, target: ForkTarget) => void; // Write digest fields before creating forked session
  readonly inheritTitle?: boolean; // Inherit source session title, default true
}

// @harness/session-fork/types
class ForkOrigin extends SessionOrigin {
  readonly forkIndex: number;
  readonly beforeMessageId?: MessageId;
  readonly afterMessageId?: MessageId;
}

interface SessionForkOptions {
  readonly beforeMessageId?: MessageId; // Fork before the specified user message
  readonly afterMessageId?: MessageId; // Fork after the specified assistant turn (mutually exclusive with beforeMessageId)
}

// @harness/session-fork/contract
const SessionForkRpcContract: RpcContract<{ // Namespace "sessionFork"
  fork: SessionForkOptions => SessionId;
}>;
```

```ts
// @harness/session-fork/ui
class UiSessionForkService {
  registerCreator(sessionId: SessionId, fork: (options?: SessionForkOptions) => Promise<boolean>): () => void; // Register forker for session; returns unregister function
  fork(sessionId: SessionId, options?: SessionForkOptions): Promise<boolean>; // Fork and open new session
  buildPromptMenuItems(params: { readonly sessionId: SessionId; readonly message: Message; readonly input?: boolean }, items: readonly MenuAction[]): MenuAction[]; // Contribute fork-before-message menu items
  buildTurnMenuItems(params: { readonly sessionId: SessionId; readonly message: Message; readonly input?: boolean }, items: readonly MenuAction[]): MenuAction[]; // Contribute fork-after-turn menu items
  registerForChat(sessionId: SessionId): void; // Register forker and /fork command in current chat Scope
}

// @harness/session-fork/workbench
const useSessionForkTurnButton: () => void; // Contribute fork button to ChatTurnActionsSlot
const useSessionForkSessionLabelHook: () => void; // Provide list label for forked sessions
const useSessionForkPromptMenu: () => void; // Contribute fork-before-message menu items
const useSessionForkTurnMenu: () => void; // Contribute fork-after-turn menu items
const useSessionForkChatSetup: () => void; // Register /fork command and fork callback
```
