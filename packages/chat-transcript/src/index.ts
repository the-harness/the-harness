import { Context, type ContextEntry } from "@harness/context";
import { inject } from "@harness/di";
import { AssistantMessage, Message, UserMessage } from "@harness/llm";
import { onScopeDispose, watch } from "reactivity";
import {
  ChatTranscriptUpdate,
  NoticeMessage,
  type ChatMessagesPage,
  type ChatTranscriptEntry,
  type ChatTranscriptEventEntry,
  type NoticeSeverity,
} from "./types.ts";

export { NoticeMessage, type NoticeSeverity };

const MAX_PAGE_SIZE = 100;
// A subscription starts with this many committed messages so the client never needs a separate
// history read to catch up.
const SNAPSHOT_SIZE = 50;
const UPDATE_DELAY_MS = 16;

interface TranscriptSubscriber {
  readonly queue: ChatTranscriptUpdate[];
  wake: (() => void) | undefined;
}

// Mirrors the visible Context tail: committed history plus any pending visible messages
// (in-flight draft and completed tool results) appended at the end.
export class ChatTranscriptService {
  private readonly context = inject(Context);
  private readonly subscribers = new Set<TranscriptSubscriber>();
  private lastLength = 0;
  private dirtyFrom: number | null = null;
  private flushTimer: ReturnType<typeof setTimeout> | undefined;
  private flushing = false;
  private disposed = false;

  constructor() {
    watch(
      () => [this.context.length, this.context.head, ...this.pendingVisible()] as const,
      () => this.observe(),
      { flush: "sync" },
    );
    onScopeDispose(() => this.dispose());
  }

  async loadMessages(options?: {
    readonly before?: number;
    readonly limit?: number;
  }): Promise<ChatMessagesPage> {
    const limit = Math.min(Math.max(options?.limit ?? 30, 1), MAX_PAGE_SIZE);
    const entries: ChatTranscriptEntry[] = [];
    let nextBefore: number | null = null;
    for await (const entry of this.visibleBackward(options?.before)) {
      if (entries.length >= limit) {
        nextBefore = entry.index + 1;
        break;
      }
      entries.push({ index: entry.index, message: Message.serialize(entry.message) });
    }
    entries.reverse();
    return {
      startIndex: entries[0]?.index ?? options?.before ?? this.tailLength,
      entries,
      nextBefore,
      hasMore: nextBefore !== null,
    };
  }

  async *subscribe(signal?: AbortSignal): AsyncGenerator<ChatTranscriptUpdate> {
    const subscriber: TranscriptSubscriber = { queue: [], wake: undefined };
    this.addSubscriber(subscriber);
    const onAbort = (): void => subscriber.wake?.();
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      // Snapshot first: registered before the read, so anything committed meanwhile is queued
      // and applied after it.
      const startIndex = Math.max(0, this.tailLength - SNAPSHOT_SIZE);
      const { messages, hasMore } = await this.readFrom(startIndex);
      if (this.disposed || signal?.aborted) return;
      yield ChatTranscriptUpdate.create({ startIndex, messages, hasMore });
      while (!this.disposed && !signal?.aborted) {
        const update = subscriber.queue.shift();
        if (update !== undefined) {
          yield update;
          continue;
        }
        await new Promise<void>((resolve) => (subscriber.wake = resolve));
        subscriber.wake = undefined;
      }
    } finally {
      signal?.removeEventListener("abort", onAbort);
      this.removeSubscriber(subscriber);
    }
  }

  // Resends the head so in-place meta changes (such as the recorded duration) reach subscribers.
  refresh(): void {
    if (this.subscribers.size > 0) this.markDirty(Math.max(0, this.tailLength - 1));
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.flushTimer !== undefined) clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
    for (const subscriber of this.subscribers) subscriber.wake?.();
    this.subscribers.clear();
  }

  private observe(): void {
    if (this.subscribers.size === 0) return;
    const length = this.tailLength;
    const previous = this.lastLength;
    this.lastLength = length;
    this.markDirty(
      length < previous ? length : length === previous ? Math.max(0, length - 1) : previous,
    );
  }

  private markDirty(from: number): void {
    this.dirtyFrom = this.dirtyFrom === null ? from : Math.min(this.dirtyFrom, from);
    if (this.flushing || this.flushTimer !== undefined) return;
    this.flushTimer = setTimeout(() => void this.flush(), UPDATE_DELAY_MS);
  }

  // Coalesces every commit or draft update in the window into one frame per distinct start index.
  private async flush(): Promise<void> {
    this.flushTimer = undefined;
    this.flushing = true;
    try {
      while (this.dirtyFrom !== null && !this.disposed && this.subscribers.size > 0) {
        const from = this.dirtyFrom;
        this.dirtyFrom = null;
        const { messages, hasMore } = await this.readFrom(from);
        if (this.disposed || this.subscribers.size === 0) return;
        const update = ChatTranscriptUpdate.create({ startIndex: from, messages, hasMore });
        for (const subscriber of this.subscribers) {
          subscriber.queue.push(update);
          subscriber.wake?.();
          subscriber.wake = undefined;
        }
      }
    } finally {
      this.flushing = false;
    }
  }

  private async readFrom(from: number): Promise<{
    messages: ChatTranscriptEventEntry[];
    hasMore: boolean;
  }> {
    const entries: ChatTranscriptEventEntry[] = [];
    let hasMore = false;
    for await (const entry of this.visibleBackward()) {
      if (entry.index < from) {
        hasMore = true;
        break;
      }
      entries.push({ index: entry.index, message: entry.message });
    }
    return { messages: entries.reverse(), hasMore };
  }

  private pendingVisible(): readonly Message[] {
    return this.context.pending.filter(
      (message) =>
        message instanceof AssistantMessage ||
        message instanceof NoticeMessage ||
        // Pending user inputs are rendered by ChatQueueList until committed.
        (message.triggersStep && !(message instanceof UserMessage)),
    );
  }

  private get tailLength(): number {
    return this.context.length + this.pendingVisible().length;
  }

  private async *visibleBackward(before?: number): AsyncIterable<ContextEntry> {
    const length = this.context.length;
    const pending = this.pendingVisible();
    const limit = before ?? length + pending.length;
    for (let i = pending.length - 1; i >= 0; i--) {
      const index = length + i;
      if (index < limit) {
        yield { index, message: pending[i]! };
      }
    }
    for await (const entry of this.context.readBackward(
      before !== undefined ? { before: Math.min(before, length) } : undefined,
    )) {
      if (
        entry.message instanceof AssistantMessage ||
        entry.message instanceof NoticeMessage ||
        entry.message.triggersStep
      ) {
        yield entry;
      }
    }
  }

  private addSubscriber(subscriber: TranscriptSubscriber): void {
    if (this.subscribers.size === 0 && !this.disposed) {
      // Start tracking from the current head so a new subscriber is not sent stale backlog.
      this.lastLength = this.tailLength;
    }
    this.subscribers.add(subscriber);
  }

  private removeSubscriber(subscriber: TranscriptSubscriber): void {
    this.subscribers.delete(subscriber);
    if (this.subscribers.size !== 0) return;
    this.dirtyFrom = null;
    if (this.flushTimer !== undefined) clearTimeout(this.flushTimer);
    this.flushTimer = undefined;
  }
}
