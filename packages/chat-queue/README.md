```ts
// @harness/chat-queue
const TurnGroupField: FieldKey<MessageMeta, string>; // groups queued messages belonging to the same turn
function getPendingTurnGroup(message: UserMessage): string; // returns the message's turnGroup (defaults to message.id)
function withTurnGroup(message: UserMessage, turnGroup: string): UserMessage; // attaches or updates turnGroup metadata on a message

// Extensible interface: validates user message submission before queue/pending/control mutations
interface ChatQueueHooks {
  readonly validateSubmit: HookSlot<UserMessage | undefined, void | Promise<void>>;
}

class ChatQueueService { // provided only in non-draft sessions (depends on Context, AgentLoop and ChatControlService)
  readonly hooks: ChatQueueHooks;
  readonly pendingHost: SyncedArrayHost<UserMessage>;
  readonly queueHost: SyncedArrayHost<UserMessage>;
  drainIfIdle(): void; // advances the next queued group when idle with no pending input or stop record
  submit(input: { readonly messages?: readonly UserMessage[]; readonly steer?: boolean }): Promise<boolean>; // validates via hooks.validateSubmit, then delivers to queue/pending and resumes or steers as needed
  push(input: { readonly target: QueueTarget; readonly messages: readonly UserMessage[] }): Promise<boolean>;
  update(input: { readonly target: QueueTarget; readonly id: MessageId; readonly message: UserMessage }): Promise<boolean>;
  remove(input: { readonly target: QueueTarget; readonly id: MessageId }): boolean;
  move(input: { readonly from: QueueTarget; readonly to: QueueTarget; readonly ids: readonly MessageId[]; readonly beforeId: MessageId | null; readonly turnGroup?: string }): boolean;
}

// @harness/chat-queue/contract
type QueueTarget = "pending" | "queue";

const ChatQueueRpcContract: {
  submit: RpcEndpoint<{ readonly messages?: readonly UserMessage[]; readonly steer?: boolean }, boolean>; // validates and delivers a user submission using backend running/queue/steer state
  push: RpcEndpoint<{ readonly target: QueueTarget; readonly messages: readonly UserMessage[] }, boolean>; // appends new ids; replaces a matching id in place
  update: RpcEndpoint<{ readonly target: QueueTarget; readonly id: MessageId; readonly message: UserMessage }, boolean>;
  remove: RpcEndpoint<{ readonly target: QueueTarget; readonly id: MessageId }, boolean>;
  move: RpcEndpoint<{ readonly from: QueueTarget; readonly to: QueueTarget; readonly ids: readonly MessageId[]; readonly beforeId: MessageId | null; readonly turnGroup?: string }, boolean>; // moves by id without resending message bodies
};

const ChatQueueStateSyncContract: {
  pending: StateSyncArrayEndpoint<typeof UserMessage.schema, false>; // read-only synced view of pending user inputs in context.pending
  queue: StateSyncArrayEndpoint<typeof UserMessage.schema, false>; // read-only synced view of queued upcoming turns
};

// @harness/chat-queue/setups
const useChatQueuePendingSync: () => void; // syncs pending user inputs in context.pending to pendingHost
const useChatQueueIdleHook: () => void; // automatically advances the next queued group when the loop goes idle without a stop record
const useChatQueueStateSyncHandlers: () => void; // registers StateSync server handlers for pending/queue
const useChatQueueRpcHandlers: () => void; // registers atomic queue operation RPC server handlers

// @harness/chat-queue/ui
type SyncListTarget = QueueTarget;
interface QueueTreeEntry {
  item: UserMessage;
  target: SyncListTarget;
  index: number;
  flatIndex: number;
  depth: 0 | 1;
}
function getPendingText(msg: UserMessage): string;
function getPendingImages(msg: UserMessage): readonly ImageBlock[];
const ChatQueueList: Component; // live editing, drag-and-drop, and keyboard actions on queued turns; emits steer with a message id

class UiChatQueueService { // provided only in non-draft sessions
  readonly pending: ComputedRef<UserMessage[]>; // top Steer queue (read-only sync + local optimistic updates)
  readonly queue: ComputedRef<UserMessage[]>; // upcoming Turn queue (read-only sync + local optimistic updates)
  submit(messages?: readonly UserMessage[], steer?: boolean): Promise<boolean>; // delegates validation and queue/pending/steer delivery to the backend
  push(target: QueueTarget, messages: readonly UserMessage[]): void;
  update(target: QueueTarget, id: MessageId, message: UserMessage): void;
  remove(target: QueueTarget, id: MessageId): void;
  move(from: QueueTarget, to: QueueTarget, ids: readonly MessageId[], beforeId: MessageId | null, turnGroup?: string): void;
  steerQueued(index?: number): void; // moves the specified queued turnGroup into pending (and triggers steer if running)
}
```
