import { SupplementaryField } from "@harness/agent-loop";
import { brand } from "@harness/brand";
import { type ChatRunEnd } from "@harness/chat-control";
import { Context } from "@harness/context";
import { CurrentScope, inject, optionalInject } from "@harness/di";
import { Message, UserMessage } from "@harness/llm";
import { SessionManager, type SessionId } from "@harness/session-manager";
import {
  ChatErrorEvent,
  ChatMessageEvent,
  ChatRunEndEvent,
  type ChatMessagesPage,
  type ChatStreamEvent,
} from "./types.ts";

export class ChatTranscriptService {
  private readonly buffer: ChatStreamEvent[] = [];
  private readonly waiters = new Set<() => void>();
  private runSeq = 0;
  private _activeBefore: number | null = null;
  private disposed = false;
  private published = new WeakSet<Message>();

  private readonly scope = inject(CurrentScope);
  private readonly sessions = inject(SessionManager);
  private readonly context = optionalInject(Context);
  private readonly sessionId = brand<SessionId>(this.scope.id);

  get activeBefore(): number | null {
    return this._activeBefore;
  }

  subscribe(signal?: AbortSignal): AsyncIterable<ChatStreamEvent> {
    const self = this;
    return {
      async *[Symbol.asyncIterator]() {
        let seenSeq = self.runSeq;
        let index = 0;
        while (!self.disposed && !signal?.aborted) {
          if (seenSeq !== self.runSeq) {
            seenSeq = self.runSeq;
            index = 0;
          }
          while (index < self.buffer.length) {
            if (signal?.aborted || self.disposed) return;
            yield self.buffer[index++]!;
          }
          if (self.disposed || signal?.aborted) return;
          await new Promise<void>((resolve) => {
            const wake = () => {
              self.waiters.delete(wake);
              signal?.removeEventListener("abort", wake);
              resolve();
            };
            self.waiters.add(wake);
            signal?.addEventListener("abort", wake, { once: true });
          });
        }
      },
    };
  }

  dispose(): void {
    this.disposed = true;
    this.wakeAll();
  }

  async loadMessages(options?: {
    readonly before?: number;
    readonly limit?: number;
  }): Promise<ChatMessagesPage> {
    const limit = Math.min(Math.max(options?.limit ?? 30, 1), 100);
    if (this.sessions.sessions.get(this.sessionId)?.draft || !this.context) {
      return { messages: [], nextBefore: null, hasMore: false };
    }
    const chunks: Message[][] = [];
    let count = 0;
    let nextBefore: number | null = null;
    let hasMore = false;

    const before = options?.before ?? this._activeBefore ?? undefined;
    const visible = (message: Message) => message.meta.get(SupplementaryField) !== true;
    const pending = this.context.pending.messages.filter(
      (message) => visible(message) && !(message instanceof UserMessage),
    );
    if (before === undefined && pending.length > 0) {
      chunks.push(pending);
      count += pending.length;
    }

    for await (const batch of this.context.readBackward(
      before !== undefined ? { before } : undefined,
    )) {
      const messages = batch.messages.filter(visible);
      if (messages.length === 0) continue;
      if (count >= limit) {
        nextBefore = batch.index + 1;
        hasMore = true;
        break;
      }
      chunks.push(messages);
      count += messages.length;
    }

    return {
      messages: chunks
        .reverse()
        .flat()
        .map((message) => Message.serialize(message)),
      nextBefore: hasMore ? nextBefore : null,
      hasMore,
    };
  }

  emit(event: ChatStreamEvent): void {
    if (this.disposed) return;
    this.buffer.push(event);
    this.wakeAll();
  }

  private wakeAll(): void {
    for (const wake of this.waiters) wake();
  }

  publish(message: Message): void {
    if (this.published.has(message)) return;
    this.published.add(message);
    this.emit(ChatMessageEvent.create({ message }));
  }

  beginRun(activeBefore: number): void {
    this.runSeq += 1;
    this.buffer.length = 0;
    this._activeBefore = activeBefore;
    this.published = new WeakSet();
    this.wakeAll();
  }

  endRun(end: ChatRunEnd): void {
    this._activeBefore = null;
    if (end.error !== undefined) {
      this.emit(ChatErrorEvent.create({ message: end.error }));
    }
    this.emit(ChatRunEndEvent.create({ end }));
  }
}
