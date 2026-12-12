```ts
// @harness/chat-control/setups
const useChatSteerStreamChunkHook: () => void; // observes stream chunks and marks whether this step has produced output
const useChatSteerToolExecuteHook: () => void; // injects steerSignal into tool calls
const useChatControlRetryErrorHook: () => void; // attaches retryable error recovery and updates retry notice
const useChatControlBatchHook: () => void; // attaches pre-send image loading hook
const useChatControlStreamChunkHook: () => void; // observes stream chunks and updates retry notice and output state
const useChatControlOutputHook: () => void; // collects model reply text
const useChatControlErrorHook: () => void; // captures unhandled error messages
const useChatControlRunWatch: () => void; // watches AgentLoop state and manages runId, notice, and runEnd events
const useChatControlStateSyncHandlers: () => void; // registers ChatControlStateSyncContract
const useChatControlRpcHandlers: () => void; // registers ChatControlRpcContract
const useChatSessionPresetPrepareSetup: () => void; // triggers preset.prepare() in session setup
const useChatSessionAgentSetup: () => void; // triggers ChatControlService.hooks.setupAgent for non-draft sessions
const useChatSessionWorkspaceInstructionsSource: () => void; // registers workspace extra dirs and instructions context source
const useChatSessionPresetSetup: () => void; // triggers preset.setup() for non-draft sessions
```

```ts

interface ChatControlHooks {
  readonly runEnd: HookSlot<ChatRunEnd>; // fires when a run ends (after runId is cleared)
  readonly setupAgent: HookSlot<void>; // fires after agent runtime (Context, AgentLoop) is mounted and before preset.setup(), for registering tools and hooks
}

class ChatControlService {
  readonly hooks: ChatControlHooks;
  readonly runId: SyncedValueHost<ChatRunId | null>; // active run ID, or null when idle
  readonly notice: SyncedValueHost<string>; // retry countdown or failure notice
  readonly isRunning: ComputedRef<boolean>; // whether a run is currently in progress
  start(message: UserMessage): void; // starts a draft session with its first message and exits draft state; for non-draft sessions, write directly to Context.pending
  abort(): boolean;
  steer(): void; // signals the running AgentLoop to release releasable tools and interrupt waiting
}

// ./ui
class UiChatControlService {
  readonly runId: ComputedRef<ChatRunId | null>;
  readonly isRunning: ComputedRef<boolean>;
  readonly notice: ShallowRef<string>;
  start(message: UserMessage): Promise<void>; // starts a draft session with its first message
  abort(): void;
  steer(): void;
}

// ./types
type ChatRunId = Branded<"ChatRunId">;

interface ChatRunEnd {
  readonly stopReason: "completed" | "aborted" | "error";
  readonly reply?: string;
  readonly error?: string;
}
```
