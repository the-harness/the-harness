```ts
const useSidechatSlashCommand: () => void; // Register /side command
const useSidechatInstructionHook: () => void; // Inject boundary prompt hook for sidechat sessions
const useSidechatRpcHandlers: () => void; // Register sidechat creation RPC handlers
// the setups above and SidechatService live in a non-draft session scope

class SidechatService {
  create(options?: CreateSidechatOptions): Promise<SessionId>; // Fork and register session inheriting source model, preset, and reasoning options; returns new session ID
}

// @harness/sidechat/types
interface CreateSidechatOptions {
  readonly beforeMessageId?: MessageId; // Defaults to active run start, or end of committed history when idle
  readonly afterMessageId?: MessageId; // Fork after the specified assistant turn (mutually exclusive with beforeMessageId)
}

class SidechatOrigin extends SessionOrigin {
  readonly forkIndex: number;
  readonly beforeMessageId?: MessageId;
  readonly afterMessageId?: MessageId;
}

class SidechatCommand extends BuiltinSlashCommand {
  readonly name: "side";
  readonly description: string;
}

// @harness/sidechat/contract
const SidechatRpcContract: RpcContract<{ // Namespace "sidechat"
  create: { beforeMessageId?: MessageId; afterMessageId?: MessageId } => SessionId;
}>;
```

```ts
class UiSidechatService {
  registerCreator(sessionId: SessionId, create: (options?: CreateSidechatOptions) => Promise<boolean>): () => void; // Register Sidechat creator for session; returns unregister function
  create(sessionId: SessionId, options?: CreateSidechatOptions): Promise<boolean>; // Create and open Sidechat from the given session
  open(session: { readonly id: SessionId; readonly title?: string }, parentSessionId: SessionId): void; // Open in existing Sidechat split group, or create a split relative to the source session's tab group
  openSession(sessionId: SessionId): boolean; // Open an existing Sidechat; returns whether the open request was handled
  buildPromptMenuItems(params: { readonly sessionId: SessionId; readonly message: Message; readonly input?: boolean }, items: readonly MenuAction[]): MenuAction[]; // Contribute open-sidechat-before-message menu items
  buildTurnMenuItems(params: { readonly sessionId: SessionId; readonly message: Message; readonly input?: boolean }, items: readonly MenuAction[]): MenuAction[]; // Contribute open-sidechat-after-turn menu items
  registerForChat(sessionId: SessionId): void; // Register creator and /side command in current chat Scope
}

// @harness/sidechat/workbench
const useSidechatTurnButton: () => void; // Contribute sidechat button to ChatTurnActionsSlot
const useSidechatSessionLabelHook: () => void; // Provide list label for sidechat sessions
const useSidechatSessionOpenHook: () => void; // Handle sidechat session open action
const useSidechatSessionOpenTabHook: () => void; // Handle sidechat tab open action
const useSidechatPromptMenu: () => void; // Contribute open-sidechat-before-message menu items
const useSidechatTurnMenu: () => void; // Contribute open-sidechat-after-turn menu items
const useSidechatChatSetup: () => void; // Register /side command and chat creation callback
```
