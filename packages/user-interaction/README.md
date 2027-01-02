# @harness/user-interaction

```ts
// Extensible base class: all suspended requests requiring human intervention
abstract class InteractionRequest extends ExtensibleVariants {
  validateResponse(data: unknown): boolean; // Subclasses may override to validate received answers
}

class UserInputInteraction extends InteractionRequest {
  readonly callId?: ToolCallId;
  readonly questions: readonly UserInputQuestion[];
  validateResponse(data: unknown): boolean; // Validate answers match questions and options
}

class ApprovalInteraction extends UserInputInteraction {} // Safety-gate approvals (ACP permission/auth, plan exit); resolving requires SessionControl instead of SessionPrompt

// @harness/user-interaction/ui
const AskUserCard: Component<{ request: UserInputInteraction; resolve: (result: InteractionResult<UserInputResponse>) => Promise<boolean> }>;
class UiInteractionService {
  readonly active: ComputedRef<ReadonlyMap<SessionId, readonly InteractionEntry[]>>; // Read-only synced map keyed by sessionId
  get(sessionId: SessionId): readonly InteractionEntry[];
  resolve(id: string, result: InteractionResult): Promise<boolean>; // Submit human interaction result
}

interface SessionInteractionOptions {
  readonly id?: SessionId; // Bare session ID; defaults to CurrentScope.id when omitted
}

class SessionInteractionService {
  constructor(options?: SessionInteractionOptions); // session id defaults to SessionDigestService, then the current Scope id
  readonly pending: ComputedRef<readonly InteractionEntry[]>;
  request<TRes = unknown>(
    req: InteractionRequest,
    options?: { signal?: AbortSignal; steerSignal?: AbortSignal }
  ): Promise<InteractionResult<TRes>>;
  resolve(id: string, result: InteractionResult): boolean; // Complete a still-pending request in this session
}

class InteractionHostService {
  readonly active: SyncedRecordHost<readonly InteractionEntry[]>;
}
```
