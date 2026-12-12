import { UiChatControlService } from "@harness/chat-control/ui";
import { inject } from "@harness/di";
import { extractText, ImageBlock, type UserMessage } from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import { TransportClient } from "@harness/transport";
import { computed, onScopeDispose, shallowReactive, shallowRef, watch, type ComputedRef } from "vue";
import {
  ChatQueueRpcContract,
  ChatQueueStateSyncContract,
  getPendingTurnGroup,
  TurnGroupField,
  withTurnGroup,
  type QueueTarget,
} from "../contract.ts";

export { getPendingTurnGroup, TurnGroupField, withTurnGroup };

export type SyncListTarget = QueueTarget;

export interface QueueTreeEntry {
  item: UserMessage;
  target: SyncListTarget;
  index: number;
  flatIndex: number;
  depth: 0 | 1;
}

export function getPendingText(msg: UserMessage): string {
  return extractText(msg.content);
}

export function getPendingImages(message: UserMessage): readonly ImageBlock[] {
  return message.content.filter(
    (block): block is ImageBlock =>
      block instanceof ImageBlock && Boolean(block.fileId || block.data || block.url),
  );
}

type OptimisticQueueOp =
  | { readonly op: "push"; readonly target: QueueTarget; readonly messages: readonly UserMessage[] }
  | { readonly op: "update"; readonly target: QueueTarget; readonly id: string; readonly message: UserMessage }
  | { readonly op: "remove"; readonly target: QueueTarget; readonly id: string }
  | {
      readonly op: "move";
      readonly from: QueueTarget;
      readonly to: QueueTarget;
      readonly ids: readonly string[];
      readonly beforeId: string | null;
      readonly turnGroup?: string;
    };

function applyOptimisticOp(
  pending: UserMessage[],
  queue: UserMessage[],
  op: OptimisticQueueOp,
): void {
  const listOf = (target: QueueTarget) => (target === "pending" ? pending : queue);
  switch (op.op) {
    case "push": {
      const list = listOf(op.target);
      for (const msg of op.messages) {
        const index = list.findIndex((item) => item.id === msg.id);
        if (index === -1) list.push(msg);
        else list[index] = msg;
      }
      return;
    }
    case "update": {
      const list = listOf(op.target);
      const idx = list.findIndex((item) => item.id === op.id);
      if (idx !== -1) list[idx] = op.message;
      return;
    }
    case "remove": {
      const list = listOf(op.target);
      const idx = list.findIndex((item) => item.id === op.id);
      if (idx !== -1) list.splice(idx, 1);
      return;
    }
    case "move": {
      const fromList = listOf(op.from);
      const moved: UserMessage[] = [];
      for (const id of op.ids) {
        const idx = fromList.findIndex((item) => item.id === id);
        if (idx !== -1) moved.push(fromList.splice(idx, 1)[0]!);
      }
      if (moved.length === 0) return;
      const nextItems =
        op.to === "queue" && op.turnGroup !== undefined
          ? moved.map((item) => withTurnGroup(item, op.turnGroup!))
          : moved;
      const toList = listOf(op.to);
      const insertIdx =
        op.beforeId === null ? -1 : toList.findIndex((item) => item.id === op.beforeId);
      toList.splice(insertIdx === -1 ? toList.length : insertIdx, 0, ...nextItems);
    }
  }
}

export class UiChatQueueService {
  readonly pending: ComputedRef<UserMessage[]>;
  readonly queue: ComputedRef<UserMessage[]>;

  private readonly chatControl = inject(UiChatControlService);
  private readonly transport = inject(TransportClient);
  private readonly queueRpc = inject(RpcClientService).use(ChatQueueRpcContract);
  private readonly queueStateSync = inject(StateSyncClientService).use(ChatQueueStateSyncContract);
  private readonly optimisticOps = shallowReactive<OptimisticQueueOp[]>([]);
  private readonly optimisticInputs = shallowReactive(
    new Map<string, ReturnType<typeof setTimeout>>(),
  );
  private readonly startingMessage = shallowRef<UserMessage | undefined>();

  constructor() {
    const projected = computed(() => {
      const pending = [...this.queueStateSync.pending.items];
      const queue = [...this.queueStateSync.queue.items];
      for (const op of this.optimisticOps) applyOptimisticOp(pending, queue, op);
      const starting = this.startingMessage.value;
      if (starting && !pending.some((item) => item.id === starting.id)) {
        pending.push(starting);
      }
      return { pending, queue };
    });
    this.pending = computed(() => projected.value.pending);
    this.queue = computed(() => projected.value.queue);

    watch(
      () => new Set(this.queueStateSync.pending.items.map(({ id }) => id)),
      (syncedIds) => {
        if (this.startingMessage.value && syncedIds.has(this.startingMessage.value.id)) {
          this.startingMessage.value = undefined;
        }
      },
    );

    watch(
      () => new Set(this.pending.value.map(({ id }) => id)),
      (pendingIds) => {
        for (const id of this.optimisticInputs.keys()) {
          if (!pendingIds.has(id)) this.clearOptimisticInput(id);
        }
      },
    );

    onScopeDispose(() => {
      for (const id of this.optimisticInputs.keys()) this.clearOptimisticInput(id);
    });
  }

  isInputInOptimisticWindow(id: string): boolean {
    return this.optimisticInputs.has(id);
  }

  markOptimisticStart(id: string): void {
    if (!this.optimisticInputs.has(id)) {
      this.optimisticInputs.set(
        id,
        setTimeout(() => this.clearOptimisticInput(id), this.transport.optimisticWindowMs.value),
      );
    }
  }

  setStartingMessage(message: UserMessage | undefined): void {
    this.startingMessage.value = message;
  }

  push(target: QueueTarget, messages: readonly UserMessage[]): void {
    if (messages.length === 0) return;
    this.enqueueOp(
      { op: "push", target, messages: [...messages] },
      () => this.queueRpc?.push({ target, messages: [...messages] }),
    );
  }

  update(target: QueueTarget, id: string, message: UserMessage): void {
    this.enqueueOp(
      { op: "update", target, id, message },
      () => this.queueRpc?.update({ target, id, message }),
    );
  }

  remove(target: QueueTarget, id: string): void {
    this.enqueueOp(
      { op: "remove", target, id },
      () => this.queueRpc?.remove({ target, id }),
    );
  }

  move(
    from: QueueTarget,
    to: QueueTarget,
    ids: readonly string[],
    beforeId: string | null,
    turnGroup?: string,
  ): void {
    if (ids.length === 0) return;
    this.enqueueOp(
      { op: "move", from, to, ids: [...ids], beforeId, turnGroup },
      () => this.queueRpc?.move({ from, to, ids: [...ids], beforeId, turnGroup }),
    );
  }

  steerQueued(index = 0): void {
    const queueItems = this.queue.value;
    const target = queueItems[index];
    if (!target) return;

    const group = getPendingTurnGroup(target);
    let start = index;
    while (start > 0 && getPendingTurnGroup(queueItems[start - 1]!) === group) start--;
    let end = index + 1;
    while (end < queueItems.length && getPendingTurnGroup(queueItems[end]!) === group) end++;

    const steeredIds = queueItems.slice(start, end).map(({ id }) => id);
    this.move("queue", "pending", steeredIds, null);
    if (this.chatControl.isRunning.value) {
      this.chatControl.steer();
    }
  }

  private clearOptimisticInput(id: string): void {
    clearTimeout(this.optimisticInputs.get(id));
    this.optimisticInputs.delete(id);
  }

  private enqueueOp(
    op: OptimisticQueueOp,
    run: () => Promise<boolean> | undefined,
  ): void {
    this.optimisticOps.push(op);
    void (run() ?? Promise.resolve(false)).finally(() => {
      const idx = this.optimisticOps.indexOf(op);
      if (idx !== -1) this.optimisticOps.splice(idx, 1);
    });
  }
}

export { default as ChatQueueList } from "./components/ChatQueueList.vue";
