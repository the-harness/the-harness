```ts
// @harness/chat-control/setups — all run in a non-draft session scope
const useChatControlRunWatch: () => void; // tracks step starts and marks the loop active while it is executing
const useChatControlStreamChunkHook: () => void; // feeds stream chunks to ChatControlService
const useChatControlOutputHook: () => void; // records replies and failed responses
const useChatControlErrorHook: () => void; // records unhandled errors; a steer preemption leaves no stop record
const useChatControlRetryErrorHook: () => void; // attaches retryable error recovery and shows the retry notice
const useChatControlSteerToolHook: () => void; // passes steerSignal to tool calls
const useChatControlStateSyncHandlers: () => void; // registers ChatControlStateSyncContract
const useChatControlRpcHandlers: () => void; // registers ChatControlRpcContract
```

```ts
class ChatControlService { // provided with Context and AgentLoop in non-draft sessions
  readonly hooks: ChatControlHooks; // extensible: cross-service reactions to the loop going quiet
  readonly active: SyncedValueHost<boolean>; // true while the loop is executing
  readonly notice: SyncedValueHost<string>; // retry countdown or failure notice
  readonly isRunning: ComputedRef<boolean>;
  readonly steerSignal: AbortSignal; // aborted when the current step is steered
  beginStep(): void; // resets steer state at the start of a loop step
  beginActivity(): void; // clears the notice and failure state when the loop starts
  endActivity(): void; // runs idle hooks and ends activity when no further work will start
  abort(): boolean;
  resume(): void; // clears StopField so the AgentLoop can send again
  steer(): void; // releases releasable tools, and preempts the step if it has not streamed yet
  waitForIdle(signal?: AbortSignal): Promise<void>; // resolves once the loop has executed and gone idle; register before sending input
}

function isPendingUserInput(message: Message): message is UserMessage; // pending user message that triggers a loop step

// ./ui
class UiChatControlService { // provided in non-draft chat scopes
  readonly isRunning: ComputedRef<boolean>;
  readonly notice: ComputedRef<string>;
  abort(): void;
  resume(): void;
  steer(): void;
}
```
