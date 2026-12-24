```ts
// @harness/session-status/ui
abstract class SessionStatus extends ExtensibleVariants {
  abstract present(): SessionStatusView; // Return default UI presentation view
  recover(): SessionStatus | undefined; // Status transition on restart recovery
  acknowledge(): SessionStatus | undefined; // Status transition when acknowledged by user
}

class UiSessionStatusService {
  readonly active: ComputedRef<ReadonlyMap<SessionId, SessionStatus>>; // Read-only synced status map
  get(sessionId: SessionId): SessionStatus | undefined;
  acknowledge(sessionId: SessionId): void; // Mark current status of session as acknowledged
  usePresenter<T extends SessionStatus>(
    ctor: VariantConstructor<T>,
    presenter: SessionStatusPresenter<T>,
  ): void; // Register presenter in current EffectScope; auto-unregisters with Scope
  present(sessionIdOrStatus: SessionId | SessionStatus | undefined): SessionStatusView;
}
```

```ts
// @harness/session-status
class SessionStatusService {
  static deriveDefaultStatus(
    agentLoop: AgentLoop,
    context: Context,
    interaction: SessionInteractionService | undefined,
  ): SessionStatus | undefined;
  readonly hooks: SessionStatusHooks; // Status derivation hooks (based on SessionDigestService)
  readonly current: ComputedRef<SessionStatus | undefined>;
  set(status: SessionStatus | undefined): void;
}

class SessionStatusHostService {
  readonly active: SyncedRecordHost<SessionStatus>; // Backend one-way sync host
  acknowledge(sessionId: SessionId, signal?: AbortSignal): Promise<void>;
}

function recoverSessionStatuses(): void; // Recover SQLite-loaded session statuses at app startup
```
