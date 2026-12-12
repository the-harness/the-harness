```ts
// @harness/chat-queue
const TurnGroupField: FieldKey<MessageMeta, string>; // groups queued messages belonging to the same turn
function getPendingTurnGroup(message: UserMessage): string; // returns the message's turnGroup (defaults to message.id)
function withTurnGroup(message: UserMessage, turnGroup: string): UserMessage; // attaches or updates turnGroup metadata on a message

class ChatQueueService { // session-level queue service (depends on Scope and ChatControlService)
  readonly pendingHost: SyncedArrayHost<UserMessage>;
  readonly queueHost: SyncedArrayHost<UserMessage>;
  bindContext(ctx: Context): void; // syncs pending user inputs in context.pending to pendingHost
  drainIfIdle(): void; // advances the next queued group when idle with no pending input
  push(input: { readonly target: QueueTarget; readonly messages: readonly UserMessage[] }): boolean;
  update(input: { readonly target: QueueTarget; readonly id: string; readonly message: UserMessage }): boolean;
  remove(input: { readonly target: QueueTarget; readonly id: string }): boolean;
  move(input: { readonly from: QueueTarget; readonly to: QueueTarget; readonly ids: readonly string[]; readonly beforeId: string | null; readonly turnGroup?: string }): boolean;
}

// @harness/chat-queue/contract
type QueueTarget = "pending" | "queue";

const ChatQueueRpcContract: {
  push: RpcEndpoint<{ readonly target: QueueTarget; readonly messages: readonly UserMessage[] }, boolean>; // appends new ids; replaces a matching id in place
  update: RpcEndpoint<{ readonly target: QueueTarget; readonly id: string; readonly message: UserMessage }, boolean>;
  remove: RpcEndpoint<{ readonly target: QueueTarget; readonly id: string }, boolean>;
  move: RpcEndpoint<{ readonly from: QueueTarget; readonly to: QueueTarget; readonly ids: readonly string[]; readonly beforeId: string | null; readonly turnGroup?: string }, boolean>; // moves by id without resending message bodies
};

const ChatQueueStateSyncContract: {
  pending: StateSyncArrayEndpoint<typeof UserMessage.schema, false>; // read-only synced view of pending user inputs in context.pending
  queue: StateSyncArrayEndpoint<typeof UserMessage.schema, false>; // read-only synced view of queued upcoming turns
};

// @harness/chat-queue/setups
const useChatQueueContextSyncHook: () => void; // syncs pending user inputs in context.pending to the queue view
const useChatQueueRunEndHook: () => void; // automatically advances the next queued group on normal runEnd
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
const ChatQueueList: Component; // queue list UI with inline editing and drag-and-drop reordering

class UiChatQueueService {
  readonly pending: ComputedRef<UserMessage[]>; // top Steer queue (read-only sync + local optimistic updates)
  readonly queue: ComputedRef<UserMessage[]>; // upcoming Turn queue (read-only sync + local optimistic updates)
  isInputInOptimisticWindow(id: string): boolean; // whether this pending input is still within the optimistic send window
  push(target: QueueTarget, messages: readonly UserMessage[]): void;
  update(target: QueueTarget, id: string, message: UserMessage): void;
  remove(target: QueueTarget, id: string): void;
  move(from: QueueTarget, to: QueueTarget, ids: readonly string[], beforeId: string | null, turnGroup?: string): void;
  steerQueued(index?: number): void; // moves the specified queued turnGroup into pending (and triggers steer if running)
}
```
