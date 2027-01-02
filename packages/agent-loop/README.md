```ts
// @harness/agent-loop/setups
const useAgentLoop: () => void; // watches shouldSend() and automatically starts run() when ready and idle
const useAgentLoopKeepAlive: () => void; // keeps the SessionRuntime mounted while a run is in progress
```

```ts
const InFlightDraftField: FieldKey<MessageMeta, boolean>; // marks the provisional assistant reply held in pending while a step streams
function isInFlightDraft(message: Message): boolean; // true when the pending message carries InFlightDraftField
function commitInFlightDraft(context: Context, messages?: readonly Message[]): readonly Message[]; // commits the pending in-flight draft, if any, ahead of explicit messages

const StopField: FieldKey<ContextState, LlmErrorInfo>; // why the loop stopped at the committed head; cleared when the user resumes
class AgentLoopUsageSource extends ModelUsageSource {} // ModelUsageSource variant for main agent loop turns

class AgentLoop {
  readonly isRunning: ComputedRef<boolean>; // whether a run is in progress
  readonly hooks: AgentLoopHooks;
  shouldSend(): boolean; // no StopField, and pending holds a message whose triggersStep is true
  run(): Promise<void>; // one step: ModelInput.build() commits pending and yields the request messages
  abort(reason: LlmErrorInfo): void; // an AbortedErrorInfo keeps a reply that already streamed text; otherwise the step rolls back and its input returns to pending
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
  readonly streamChunk: HookSlot<LlmChunk, Promise<void>>; // observes single-step model stream chunks in the main loop
  readonly handleOutput: HookSlot<HandleOutputInput, Promise<void>>; // consumes model output (e.g. runs tools and appends results to pending)
  readonly handleError: HookSlot<HandleErrorInput, Promise<void>>; // error-handling onion chain (terminal default records stop info)
}
```
