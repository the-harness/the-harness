```ts
// @harness/agent-loop/setups
const useAgentLoop: () => void; // watches shouldSend() and automatically starts run() when ready and idle
```

```ts
const InFlightDraftField: FieldKey<MessageMeta, boolean>; // marks the provisional assistant reply held in pending while a step streams
function isInFlightDraft(message: Message): boolean; // true when the pending message carries InFlightDraftField
function commitInFlightDraft(context: Context, messages?: readonly Message[]): readonly Message[]; // commits the pending in-flight draft, if any, ahead of explicit messages

const StopField: FieldKey<ContextState, LlmErrorInfo>; // why the loop stopped at the committed head; cleared when the user resumes
class AgentLoopUsageSource extends ModelUsageSource {} // ModelUsageSource variant for main agent loop turns

class AgentLoop {
  readonly isRunning: ComputedRef<boolean>;
  readonly hooks: AgentLoopHooks;
  shouldSend(): boolean; // no StopField, and pending holds a message whose triggersStep is true
  run(): Promise<void>;
  abort(reason: LlmErrorInfo): void; // an AbortedErrorInfo keeps a reply that already streamed text; otherwise the step rolls back and its input returns to pending
  constructHistory(signal: AbortSignal, options?: { readonly readOnly?: boolean }): Promise<Message[]>;
}

class ConstructContext {
  readonly done: boolean;
  prepend(messages: readonly Message[]): void; // prepends messages before already collected messages
  complete(messages: readonly Message[], transformTail?: (tail: Message[]) => readonly Message[]): void; // replaces this entry and earlier history with messages, stops traversal, and optionally transforms collected tail
  toMessages(): Message[];
}

type ConstructEntryHandler = (entry: ContextEntry) => void | Promise<void>;

interface ConstructMessagesInput {
  readonly context: ConstructContext;
  readonly signal: AbortSignal;
  readonly readOnly?: boolean; // true when inspecting active history without triggering loop/compaction side effects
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
  readonly constructMessages: HookSlot<ConstructMessagesInput, Promise<ConstructEntryHandler>>; // returns a handler that walks ContextEntry backwards and updates ConstructContext until done
  readonly prepareMessages: HookSlot<readonly Message[], Promise<readonly Message[]>>; // before next(): rewrite context.pending; innermost: calls context.commit() and returns committed messages; after next(): read-only view projection
  readonly streamChunk: HookSlot<LlmChunk, Promise<void>>; // observes single-step model stream chunks in the main loop
  readonly handleOutput: HookSlot<HandleOutputInput, Promise<void>>; // consumes model output (e.g. runs tools and appends results to pending)
  readonly handleError: HookSlot<HandleErrorInput, Promise<void>>; // error-handling onion chain (terminal default records stop info)
}
```
