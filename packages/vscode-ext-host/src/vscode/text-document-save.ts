import {
  Disposable,
  TextEdit,
  type Event,
  type TextDocumentData,
  type TextDocumentSaveReason,
  type TextDocumentSnapshot,
} from "@harness/vscode-types";
import type { ExtHostBridge } from "./bridge.ts";
import { reviveTextDocument } from "./document.ts";

interface TextDocumentWillSaveEvent {
  readonly document: TextDocumentData;
  readonly reason: TextDocumentSaveReason;
  waitUntil(thenable: PromiseLike<unknown>): void;
}

type Participant = {
  listener: (event: TextDocumentWillSaveEvent) => unknown;
  thisArgs: unknown;
  failures: number;
};

const failureLimit = 3;

export function createTextDocumentSaveApi(bridge: ExtHostBridge) {
  const participants = new Map<number, Participant>();
  let nextId = 0;
  const onWillSaveTextDocument: Event<TextDocumentWillSaveEvent> = (
    listener,
    thisArgs,
    disposables,
  ) => {
    const id = ++nextId;
    participants.set(id, { listener, thisArgs, failures: 0 });
    const disposable = new Disposable(() => participants.delete(id));
    disposables?.push(disposable);
    return disposable;
  };

  bridge.commandHandlers.set("__ws.textSaveParticipants", () =>
    [...participants]
      .filter(([, participant]) => participant.failures < failureLimit)
      .map(([id]) => id),
  );

  bridge.commandHandlers.set("__ws.participateInTextSave", async (id, raw, reason) => {
    const participant = participants.get(id as number);
    const signal = bridge.getRequestSignal?.();
    if (!participant || participant.failures >= failureLimit || signal?.aborted) return [];
    const snapshot = raw as TextDocumentSnapshot;
    const document = reviveTextDocument(bridge, snapshot);
    if (document.isClosed || document.version !== snapshot.version) return [];

    const pending: Promise<unknown>[] = [];
    let accepting = true;
    const event: TextDocumentWillSaveEvent = Object.freeze({
      document,
      reason: reason as TextDocumentSaveReason,
      waitUntil(thenable: PromiseLike<unknown>) {
        if (!accepting) throw new Error("waitUntil must be called during the save event");
        const promise = Promise.resolve(thenable);
        pending.push(promise);
        void promise.catch(() => undefined);
      },
    });
    let failed = false;
    const fail = (error: unknown) => {
      if (failed) return;
      failed = true;
      participant.failures++;
      console.error(error);
    };
    const canceled = Promise.withResolvers<undefined>();
    const cancel = () => canceled.resolve(undefined);
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      try {
        void Promise.resolve(participant.listener.call(participant.thisArgs, event)).catch(fail);
      } finally {
        accepting = false;
      }
      const values = await Promise.race([Promise.all(pending), canceled.promise]);
      if (signal?.aborted) {
        fail(new Error("Text document save participant timed out"));
        return [];
      }
      if (failed || document.version !== snapshot.version || !participants.has(id as number))
        return [];
      return (values ?? []).flatMap((value) =>
        Array.isArray(value) && value.every((edit) => edit instanceof TextEdit) ? value : [],
      );
    } catch (error) {
      fail(error);
      return [];
    } finally {
      signal?.removeEventListener("abort", cancel);
    }
  });

  return { onWillSaveTextDocument };
}
