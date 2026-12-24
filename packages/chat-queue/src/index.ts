import { AgentLoop, StopField } from "@harness/agent-loop";
import { ChatControlService, isPendingUserInput } from "@harness/chat-control";
import { Context } from "@harness/context";
import { inject } from "@harness/di";
import { ImageStorageService } from "@harness/image-storage";
import { type Message, type MessageId, UserMessage } from "@harness/llm";
import { SyncedArrayHost } from "@harness/state-sync";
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

export class ChatQueueService {
  private readonly images = inject(ImageStorageService);
  private readonly control = inject(ChatControlService);
  private readonly context = inject(Context);
  private readonly loop = inject(AgentLoop);
  readonly pendingHost = new SyncedArrayHost<UserMessage>();
  readonly queueHost = new SyncedArrayHost<UserMessage>();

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
    for (const message of messages) {
      const list = this.listOf(target);
      const index = list.findIndex((item) => matchesTarget(target, item) && item.id === message.id);
      if (index === -1) appendTarget(list, target, [message]);
      else list[index] = message;
    }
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
    const list = this.listOf(target);
    const idx = list.findIndex((item) => matchesTarget(target, item) && item.id === id);
    if (idx === -1) return false;
    list[idx] = message;
    return true;
  }

  remove({ target, id }: { readonly target: QueueTarget; readonly id: MessageId }): boolean {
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
    readonly ids: readonly MessageId[];
    readonly beforeId: MessageId | null;
    readonly turnGroup?: string;
  }): boolean {
    if (ids.length === 0) return false;
    // Publish a reorder once. An intermediate removal ends live edits on subscribed clients.
    const reordered = from === "queue" && to === "queue" ? [...this.queueHost.items] : undefined;
    const fromList = reordered ?? this.listOf(from);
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
    const toList = reordered ?? this.listOf(to);
    if (beforeId === null) {
      appendTarget(toList, to, nextItems);
    } else {
      const insertIdx = toList.findIndex(
        (item) => matchesTarget(to, item) && item.id === beforeId,
      );
      if (insertIdx !== -1) toList.splice(insertIdx, 0, ...nextItems);
      else appendTarget(toList, to, nextItems);
    }
    if (reordered) this.queueHost.items.splice(0, this.queueHost.items.length, ...reordered);
    if (to === "pending") this.control.resume();
    this.drainIfIdle();
    return true;
  }

  private listOf(target: QueueTarget): Message[] {
    return target === "queue" ? this.queueHost.items : this.context.pending;
  }

  drainIfIdle(): void {
    if (
      this.loop.isRunning.value ||
      this.context.state.get(StopField) !== undefined ||
      this.loop.shouldSend() ||
      this.queueHost.items.length === 0
    ) {
      return;
    }
    if (!this.context.pending.some(isPendingUserInput)) {
      drainQueueGroup(this.queueHost.items, this.context);
      this.control.resume();
    }
  }
}
