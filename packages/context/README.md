```ts
class ContextState extends ExtensibleFields {} // extensible cumulative timeline state carried across commits and restored on clone/reset

interface ContextEntry {
  readonly index: number;
  readonly message: Message;
}

interface ContextReadOptions {
  readonly before?: number; // exclusive upper message index; omit to read from latest message
}


class Context {
  readonly id: string;
  readonly length: number; // reactive count of committed messages
  readonly head: Message | null; // reactive latest committed message
  readonly pending: Message[]; // reactive queued messages not yet committed
  readonly state: ContextState; // reactive cumulative timeline state
  constructor(); // uses current Scope.id, or generates one if omitted
  commit(messages?: readonly Message[]): readonly Message[]; // atomically commits pending (when omitted) or the provided messages, removing committed messages from pending
  uncommit(at: number): Promise<void>; // moves committed messages from `at` back to the front of pending while preserving current state
  reset(at: number, expectedNextId?: MessageId): Promise<void>; // rewinds committed history and state to keep the first `at` messages; pending is kept
  readBackward(options?: ContextReadOptions): AsyncIterable<ContextEntry>; // asynchronously reads committed history backwards
  clone(at?: number, id?: string, expectedNextId?: MessageId): Promise<string>; // creates an independent branch from the current position or index; auto-generates id if omitted
}
```
