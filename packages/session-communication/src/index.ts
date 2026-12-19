import { AgentLoop, StopField } from "@harness/agent-loop";
import { ChatControlService } from "@harness/chat-control";
import { Context } from "@harness/context";
import { CurrentScope, defineSetup, inject } from "@harness/di";
import { AbortedErrorInfo, type ContentBlock, type Message, type MessageId } from "@harness/llm";
import { SessionManager } from "@harness/session-manager";
import { onScopeDispose } from "reactivity";

export interface SentMessage {
  readonly answer: Promise<readonly ContentBlock[]>;
}

interface AnswerWaiter {
  readonly ids: readonly MessageId[];
  readonly resolve: (content: readonly ContentBlock[]) => void;
  readonly reject: (reason: unknown) => void;
}

interface SessionTracker {
  readonly context: Context;
  readonly control: ChatControlService;
  readonly pendingWaiters: Map<MessageId, AnswerWaiter>;
  readonly activeRunWaiters: AnswerWaiter[];
}

function deletePendingWaiter(tracker: SessionTracker, waiter: AnswerWaiter): void {
  for (const id of waiter.ids) {
    if (tracker.pendingWaiters.get(id) === waiter) {
      tracker.pendingWaiters.delete(id);
    }
  }
}

function removeActiveWaiter(tracker: SessionTracker, waiter: AnswerWaiter): void {
  const index = tracker.activeRunWaiters.indexOf(waiter);
  if (index !== -1) tracker.activeRunWaiters.splice(index, 1);
}

export class SessionCommunication {
  private readonly sessions = inject(SessionManager);
  /** @internal */
  readonly trackers = new WeakMap<CurrentScope, SessionTracker>();

  async send(
    targetId: string,
    messages: readonly Message[],
    signal?: AbortSignal,
  ): Promise<SentMessage> {
    signal?.throwIfAborted();
    if (messages.length === 0) return { answer: Promise.resolve([]) };

    const session = this.sessions.sessions.get(targetId);
    const tracker =
      session && !session.draft ? this.trackers.get(session.scope.get(CurrentScope)) : undefined;
    if (!tracker) {
      throw new Error(`Session '${targetId}' is not available`);
    }

    let resolveAnswer!: (content: readonly ContentBlock[]) => void;
    let rejectAnswer!: (reason: unknown) => void;
    const answer = new Promise<readonly ContentBlock[]>((resolve, reject) => {
      resolveAnswer = resolve;
      rejectAnswer = reject;
    });

    const ids = messages.map((message) => message.id);
    let waiter!: AnswerWaiter;
    const cleanup = () => signal?.removeEventListener("abort", onAbort);
    const onAbort = () => {
      deletePendingWaiter(tracker, waiter);
      removeActiveWaiter(tracker, waiter);
      rejectAnswer(signal!.reason);
    };
    waiter = {
      ids,
      resolve(content) {
        cleanup();
        resolveAnswer(content);
      },
      reject(reason) {
        cleanup();
        rejectAnswer(reason);
      },
    };

    if (signal) signal.addEventListener("abort", onAbort, { once: true });
    for (const id of ids) tracker.pendingWaiters.set(id, waiter);
    tracker.context.pending.push(...messages);

    if (messages.some((message) => message.triggersStep)) {
      tracker.control.resume();
    }

    return { answer };
  }
}

export const useSessionCommunication = defineSetup(() => {
  const communication = inject(SessionCommunication);
  const scope = inject(CurrentScope);
  const context = inject(Context);
  const control = inject(ChatControlService);
  const loop = inject(AgentLoop);

  const tracker: SessionTracker = {
    context,
    control,
    pendingWaiters: new Map(),
    activeRunWaiters: [],
  };
  communication.trackers.set(scope, tracker);

  let lastContent: readonly ContentBlock[] | undefined;

  loop.hooks.prepareMessages.use(async (history, next) => {
    const messages = await next(history);
    for (let index = history.length; index < messages.length; index++) {
      const waiter = tracker.pendingWaiters.get(messages[index]!.id);
      if (!waiter) continue;
      deletePendingWaiter(tracker, waiter);
      tracker.activeRunWaiters.push(waiter);
    }
    return messages;
  });

  loop.hooks.handleOutput.use(async ({ response }, next) => {
    if (!response.error) {
      lastContent = response.message.content;
    }
    await next();
  });

  control.hooks.idle.use((_, next) => {
    next();
    const content = lastContent ?? [];
    lastContent = undefined;
    const waiters = tracker.activeRunWaiters.splice(0);
    const stop = context.state.get(StopField);
    if (stop === undefined) {
      for (const waiter of waiters) waiter.resolve(content);
      return;
    }
    const error = new Error(
      stop instanceof AbortedErrorInfo
        ? "Session run aborted"
        : (stop.message || "Session run failed"),
    );
    for (const waiter of waiters) waiter.reject(error);
  });

  onScopeDispose(() => {
    communication.trackers.delete(scope);
    const error = new Error("Session closed");
    const pending = new Set(tracker.pendingWaiters.values());
    tracker.pendingWaiters.clear();
    for (const waiter of pending) waiter.reject(error);
    for (const waiter of tracker.activeRunWaiters.splice(0)) waiter.reject(error);
  });
});
