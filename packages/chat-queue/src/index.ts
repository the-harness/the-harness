import { AgentLoop, StopField } from "@harness/agent-loop";
import { ChatControlService, isPendingUserInput } from "@harness/chat-control";
import { Context, ContextState } from "@harness/context";
import { inject, onServiceInit } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import { ImageStorageService } from "@harness/image-storage";
import { type Message, type MessageId, UserMessage } from "@harness/llm";
import { SyncedArrayHost, watchPublish } from "@harness/state-sync";
import { z } from "zod";
import {
  getPendingTurnGroup,
  TurnGroupField,
  withTurnGroup,
  type QueueTarget,
} from "./contract.ts";

export { getPendingTurnGroup, TurnGroupField, withTurnGroup };

function matchesTarget(target: QueueTarget, item: Message): boolean {
  return target === "pending" ? isPendingUserInput(item) : true;
}

function appendTarget(list: Message[], target: QueueTarget, messages: readonly UserMessage[]): void {
  if (messages.length === 0) return;
  if (target === "queue") {
    list.push(...messages);
    return;
  }
  let lastMatch = -1;
  for (let i = list.length - 1; i >= 0; i--) {
    if (isPendingUserInput(list[i]!)) {
      lastMatch = i;
      break;
    }
  }
  list.splice(lastMatch === -1 ? list.length : lastMatch + 1, 0, ...messages);
}

function drainQueueGroup(queue: UserMessage[], ctx: Context): void {
  const head = queue[0];
  if (!head) return;
  let count = 1;
  while (count < queue.length && getPendingTurnGroup(queue[count]!) === getPendingTurnGroup(head)) {
    count++;
  }
  ctx.pending.push(...queue.splice(0, count));
}

const QueueField = ContextState.defineField("core:chat-queue:queue", z.array(UserMessage.schema));

// Extensible interface: validates user message submission before queue/pending/control mutations. Noted in README.md.
export interface ChatQueueHooks {
  readonly validateSubmit: HookSlot<UserMessage | undefined, void | Promise<void>>;
}

export class ChatQueueService {
  readonly hooks: ChatQueueHooks = {
    validateSubmit: new HookSlot(),
  };
  private readonly images = inject(ImageStorageService);
  private readonly control = inject(ChatControlService);
  private readonly context = inject(Context);
  private readonly loop = inject(AgentLoop);
  readonly pendingHost = new SyncedArrayHost<UserMessage>();
  readonly queueHost = new SyncedArrayHost<UserMessage>();

  constructor() {
    const syncQueue = () => {
      const next = this.readQueue();
      this.queueHost.items.splice(0, this.queueHost.items.length, ...next);
    };
    watchPublish(() => this.context.state.get(QueueField), syncQueue);
    onServiceInit(syncQueue);
  }

  async submit({
    messages = [],
    steer,
  }: {
    readonly messages?: readonly UserMessage[];
    readonly steer?: boolean;
  }): Promise<boolean> {
    if (messages.length === 0) {
      await this.hooks.validateSubmit.run(undefined, () => undefined);
    } else {
      for (const item of messages) {
        await this.hooks.validateSubmit.run(item, () => undefined);
      }
    }
    const running = this.control.isRunning.value;
    if (messages.length === 0) {
      if (!running && this.context.pending.some(isPendingUserInput)) {
        this.control.resume();
        return true;
      }
      const queue = this.readQueue();
      const head = queue[0];
      if (!head) return false;
      const group = getPendingTurnGroup(head);
      const ids: MessageId[] = [];
      for (const item of queue) {
        if (getPendingTurnGroup(item) !== group) break;
        ids.push(item.id);
      }
      const moved = this.move({ from: "queue", to: "pending", ids, beforeId: null });
      if (moved && running) this.control.steer();
      return moved;
    }
    if (!steer && (running || this.readQueue().length > 0)) {
      const group = messages[0]!.id;
      return this.push({
        target: "queue",
        messages: messages.length > 1 ? messages.map((item) => withTurnGroup(item, group)) : messages,
      });
    }
    const pushed = await this.push({ target: "pending", messages });
    if (pushed && running) this.control.steer();
    return pushed;
  }

  async push({
    target,
    messages,
  }: {
    readonly target: QueueTarget;
    readonly messages: readonly UserMessage[];
  }): Promise<boolean> {
    const images = this.images;
    messages = await Promise.all(messages.map((message) => images.persistMessage(message)));
    if (messages.length === 0) return false;
    this.mutate(target, (list) => {
      for (const message of messages) {
        const index = list.findIndex((item) => matchesTarget(target, item) && item.id === message.id);
        if (index === -1) appendTarget(list, target, [message]);
        else list[index] = message;
      }
    });
    if (target === "pending") this.control.resume();
    this.drainIfIdle();
    return true;
  }

  async update({
    target,
    id,
    message,
  }: {
    readonly target: QueueTarget;
    readonly id: MessageId;
    readonly message: UserMessage;
  }): Promise<boolean> {
    message = await this.images.persistMessage(message);
    return this.mutate(target, (list) => {
      const idx = list.findIndex((item) => matchesTarget(target, item) && item.id === id);
      if (idx === -1) return false;
      list[idx] = message;
      return true;
    });
  }

  remove({ target, id }: { readonly target: QueueTarget; readonly id: MessageId }): boolean {
    const removed = this.mutate(target, (list) => {
      const idx = list.findIndex((item) => matchesTarget(target, item) && item.id === id);
      if (idx === -1) return false;
      list.splice(idx, 1);
      return true;
    });
    if (!removed) return false;
    this.drainIfIdle();
    return true;
  }

  move({
    from,
    to,
    ids,
    beforeId,
    turnGroup,
  }: {
    readonly from: QueueTarget;
    readonly to: QueueTarget;
    readonly ids: readonly MessageId[];
    readonly beforeId: MessageId | null;
    readonly turnGroup?: string;
  }): boolean {
    if (ids.length === 0) return false;
    const extractMoved = (list: Message[]): UserMessage[] => {
      const moved: UserMessage[] = [];
      for (const id of ids) {
        const idx = list.findIndex((item) => matchesTarget(from, item) && item.id === id);
        if (idx === -1) continue;
        const [item] = list.splice(idx, 1);
        if (item) moved.push(item as UserMessage);
      }
      return moved;
    };
    const insertMoved = (list: Message[], items: readonly UserMessage[]) => {
      if (beforeId === null) {
        appendTarget(list, to, items);
        return;
      }
      const insertIdx = list.findIndex((item) => matchesTarget(to, item) && item.id === beforeId);
      if (insertIdx !== -1) list.splice(insertIdx, 0, ...items);
      else appendTarget(list, to, items);
    };

    const moved =
      from === to
        ? this.mutate(from, (list) => {
            const items = extractMoved(list);
            if (items.length === 0) return false;
            const nextItems =
              to === "queue" && turnGroup !== undefined
                ? items.map((item) => withTurnGroup(item, turnGroup))
                : items;
            insertMoved(list, nextItems);
            return true;
          })
        : (() => {
            const items = this.mutate(from, extractMoved);
            if (items.length === 0) return false;
            const nextItems =
              to === "queue" && turnGroup !== undefined
                ? items.map((item) => withTurnGroup(item, turnGroup))
                : items;
            this.mutate(to, (list) => insertMoved(list, nextItems));
            return true;
          })();
    if (!moved) return false;
    if (to === "pending") this.control.resume();
    this.drainIfIdle();
    return true;
  }

  private readQueue(): readonly UserMessage[] {
    return this.context.state.get(QueueField) ?? [];
  }

  private writeQueue(list: readonly UserMessage[]): void {
    if (list.length === 0) this.context.state.delete(QueueField);
    else this.context.state.set(QueueField, list);
  }

  private mutate<T>(target: QueueTarget, fn: (list: Message[]) => T): T {
    if (target === "pending") return fn(this.context.pending);
    const next = [...this.readQueue()];
    const result = fn(next);
    this.writeQueue(next);
    return result;
  }

  drainIfIdle(): void {
    const queue = this.readQueue();
    if (
      this.loop.isRunning.value ||
      this.context.state.get(StopField) !== undefined ||
      this.loop.shouldSend() ||
      queue.length === 0
    ) {
      return;
    }
    if (!this.context.pending.some(isPendingUserInput)) {
      const next = [...queue];
      drainQueueGroup(next, this.context);
      this.writeQueue(next);
      this.control.resume();
    }
  }
}
