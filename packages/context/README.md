```ts
class BatchMeta extends ExtensibleFields {}

interface ContextBatch {
  readonly index: number;
  readonly messages: readonly Message[];
  readonly meta: BatchMeta; // metadata mutations apply only to the current context
}

interface PendingBatch extends ContextBatch {
  readonly messages: Message[];
}

interface ContextCursor {
  readonly batchIndex: number; // batchCount denotes pending
  readonly messageCount?: number; // number of messages to keep; defaults to the entire batch or pending
  readonly nextMessageId?: string; // verifies the first message after the cursor; rejects branching if its position changed
}

interface ContextReadOptions {
  readonly before?: number; // only read batches with index < before
}

class Context {
  readonly id: string;
  readonly pending: PendingBatch;
  readonly hooks: ContextHooks;
  constructor(); // uses current Scope.id, or generates one if omitted
  batch(): ContextBatch; // takes pending and passes it to hooks.batch, where the innermost handler commits a new batch
  unbatch(): Promise<void>; // reverts the latest batch and places its messages back at the front of pending
  readBackward(options?: ContextReadOptions): AsyncIterable<ContextBatch>; // asynchronously reads committed batches backwards
  clone(at?: ContextCursor, id?: string): Promise<string>; // creates an independent branch from the current position or cursor; auto-generates id if omitted; returns new context id
}

interface ContextHooks {
  readonly batch: HookSlot<readonly Message[], ContextBatch>; // input is the taken pending messages; hooks call next(messages) synchronously to commit the batch
}
```
