```ts
// @harness/agent-loop/setups
const useAgentLoop: () => void; // watches shouldSend() and automatically starts run() when ready and idle
```

```ts
const SupplementaryField: FieldKey<MessageMeta, boolean>; // marks supplementary messages (do not trigger loop send on their own)

class AgentLoop {
  readonly isRunning: ComputedRef<boolean>;
  readonly hooks: AgentLoopHooks;
  shouldSend(): boolean; // returns whether a new model request should be sent
  run(): Promise<void>;
  abort(reason: LlmErrorInfo): void;
}

class RunErrorMessage extends Message {
  readonly error: LlmErrorInfo;
}

class ConstructContext {
  readonly done: boolean;
  prepend(messages: readonly Message[]): void; // prepends the current batch messages before already collected messages
  complete(messages: readonly Message[], transformTail?: (tail: Message[]) => readonly Message[]): void; // replaces this batch and earlier history with messages, stops traversal, and optionally transforms collected tail
  toMessages(): Message[];
}

type ConstructBatchHandler = (batch: ContextBatch) => void | Promise<void>;

interface ConstructMessagesInput {
  readonly context: ConstructContext;
  readonly signal: AbortSignal;
}

interface HandleOutputInput {
  readonly response: LlmResponse;
  readonly signal: AbortSignal;
}

interface HandleErrorInput {
  readonly error: LlmErrorInfo;
  readonly signal: AbortSignal;
}

interface AgentLoopHooks {
  readonly constructMessages: HookSlot<ConstructMessagesInput, Promise<ConstructBatchHandler>>; // returns a handler that walks ContextBatch backwards and updates ConstructContext until done
  readonly batchMessages: HookSlot<readonly Message[], Promise<readonly Message[]>>; // before next(): rewrite context.pending; innermost: calls context.batch() and returns sealed messages; after next(): read-only view projection
  readonly streamChunk: HookSlot<LlmChunk, Promise<void>>; // observes single-step model stream chunks in the main loop
  readonly handleOutput: HookSlot<HandleOutputInput, Promise<void>>; // consumes model output (e.g. runs tools and appends results to pending)
  readonly handleError: HookSlot<HandleErrorInput, Promise<void>>; // error-handling onion chain (terminal default records stop info)
}
```
