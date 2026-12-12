import { ChatControlService, isPendingUserInput } from "@harness/chat-control";
import { Context } from "@harness/context";
import { inject, optionalInject } from "@harness/di";
import { type Message, UserMessage } from "@harness/llm";
import { SyncedArrayHost } from "@harness/state-sync";
import { watchEffect } from "reactivity";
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
  ctx.pending.messages.push(...queue.splice(0, count));
}

export class ChatQueueService {
  private readonly control = inject(ChatControlService);
  private boundContext: Context | undefined = optionalInject(Context);
  readonly pendingHost = new SyncedArrayHost<UserMessage>();
  readonly queueHost = new SyncedArrayHost<UserMessage>();

  bindContext(ctx: Context): void {
    this.boundContext = ctx;
    watchEffect(
      () => {
        const items = ctx.pending.messages.filter(isPendingUserInput);
        const current = this.pendingHost.items;
        if (items.length === current.length && items.every((item, i) => item === current[i])) {
          return;
        }
        current.splice(0, current.length, ...items);
      },
      { flush: "sync" },
    );
  }

  push({
    target,
    messages,
  }: {
    readonly target: QueueTarget;
    readonly messages: readonly UserMessage[];
  }): boolean {
    if (messages.length === 0) return false;
    for (const message of messages) {
      if (!this.update({ target, id: message.id, message })) {
        appendTarget(this.listOf(target), target, [message]);
      }
    }
    this.drainIfIdle();
    return true;
  }

  update({
    target,
    id,
    message,
  }: {
    readonly target: QueueTarget;
    readonly id: string;
    readonly message: UserMessage;
  }): boolean {
    const list = this.listOf(target);
    const idx = list.findIndex((item) => matchesTarget(target, item) && item.id === id);
    if (idx === -1) return false;
    list[idx] = message;
    return true;
  }

  remove({ target, id }: { readonly target: QueueTarget; readonly id: string }): boolean {
    const list = this.listOf(target);
    const idx = list.findIndex((item) => matchesTarget(target, item) && item.id === id);
    if (idx === -1) return false;
    list.splice(idx, 1);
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
    readonly ids: readonly string[];
    readonly beforeId: string | null;
    readonly turnGroup?: string;
  }): boolean {
    if (ids.length === 0) return false;
    const fromList = this.listOf(from);
    const moved: UserMessage[] = [];
    for (const id of ids) {
      const idx = fromList.findIndex((item) => matchesTarget(from, item) && item.id === id);
      if (idx === -1) continue;
      const [item] = fromList.splice(idx, 1);
      if (item) moved.push(item as UserMessage);
    }
    if (moved.length === 0) return false;
    const nextItems =
      to === "queue" && turnGroup !== undefined
        ? moved.map((item) => withTurnGroup(item, turnGroup))
        : moved;
    const toList = this.listOf(to);
    if (beforeId === null) {
      appendTarget(toList, to, nextItems);
    } else {
      const insertIdx = toList.findIndex(
        (item) => matchesTarget(to, item) && item.id === beforeId,
      );
      if (insertIdx !== -1) toList.splice(insertIdx, 0, ...nextItems);
      else appendTarget(toList, to, nextItems);
    }
    this.drainIfIdle();
    return true;
  }

  private listOf(target: QueueTarget): Message[] {
    if (target === "queue") return this.queueHost.items;
    const ctx = this.boundContext;
    if (!ctx) throw new Error("A draft session has no context yet.");
    return ctx.pending.messages;
  }

  drainIfIdle(): void {
    if (this.control.isRunning.value || this.queueHost.items.length === 0) return;
    const ctx = this.boundContext;
    if (ctx && !ctx.pending.messages.some(isPendingUserInput)) {
      drainQueueGroup(this.queueHost.items, ctx);
    }
  }
}
