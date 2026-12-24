```ts
// @harness/session-digest/types
class SessionDigest extends ExtensibleFields {}
// Extensible interface: subclass with @variant("<author>:<package>:<name>") to describe how a session was created
class SessionOrigin extends ExtensibleVariants {
  inheritsParentAccess(): boolean; // false by default; true makes the parent session an AccessResource parent
}
const SessionOriginField: FieldKey<SessionDigest, SessionOrigin>;
const sessionWorkspaceIdField: FieldKey<SessionDigest, WorkspaceId>;
const sessionCreatedAtField: FieldKey<SessionDigest, number>;
const sessionUpdatedAtField: FieldKey<SessionDigest, number>;
```

```ts
// @harness/session-digest
interface SessionDigestStoreOptions {
  readonly onError?: (error: unknown) => void;
}

class SessionDigestStore {
  readonly digests: ShallowReactive<ReadonlyMap<SessionId, SessionDigest>>; // In-memory per-session digest cache, batched to SQLite
  readonly host: SyncedRecordHost<Record<string, unknown>>;
  constructor(options?: SessionDigestStoreOptions);
  get(sessionId: SessionId): SessionDigest; // Get SessionDigest instance for session and enroll in reactive persistence tracking
  delete(sessionId: SessionId): boolean; // Delete in-memory digest and SQLite record for session
  flush(): Promise<void>; // Wait for accepted changes to flush to disk
  initSession(id: SessionId, workspaceId: WorkspaceId): void;
}

interface SessionDigestServiceOptions {
  readonly id: SessionId;
}

class SessionDigestService {
  readonly id: SessionId;
  readonly digest: SessionDigest;
  constructor(options: SessionDigestServiceOptions);
  get<TValue>(key: FieldKey<SessionDigest, TValue>): TValue | undefined;
  has<TValue>(key: FieldKey<SessionDigest, TValue>): boolean;
  set<TValue>(key: FieldKey<SessionDigest, TValue>, value: TValue): this;
  delete<TValue>(key: FieldKey<SessionDigest, TValue>): boolean;
}

// @harness/session-digest/contract
const SessionDigestStateSyncContract: StateSyncContract<{
  readonly digests: StateSyncRecordEndpoint<z.ZodType<Record<string, unknown>>>;
}>;
const SessionDigestRpcContract: RpcContract<{
  init: { id: SessionId; workspaceId: WorkspaceId } => void;
}>;

// @harness/session-digest/access
const sessionCreatorPrincipalField: FieldKey<SessionDigest, AccessPrincipal>; // Write-once creator identity for non-Owner created sessions

// @harness/session-digest/setups
function useSessionAccessHooks(): void; // Registers AccessPolicyService parents (Session -> Workspace, Subagent -> parent Session) and SessionCreatorAccessConstraint hooks

// @harness/session-digest/ui
// Extensible interface: label hook for deriving a fallback label from a session digest
interface UiSessionDigestHooks {
  readonly label: HookSlot<SessionDigest, string | undefined>;
}

class UiSessionDigestService {
  readonly synced: ComputedRef<boolean>;
  readonly hooks: UiSessionDigestHooks;
  get(id: SessionId): SessionDigest;
  workspaceId(id: SessionId): WorkspaceId;
  createdAt(id: SessionId): number;
  updatedAt(id: SessionId): number;
  label(id: SessionId): string | undefined;
  init(id: SessionId, workspaceId: WorkspaceId): Promise<void>; // Seeds pending digest and calls SessionDigestRpcContract.init
}

function useUiSessionAccessHooks(): void; // Registers AccessPolicyService parents (Session -> Workspace, Subagent -> parent Session) and SessionCreatorAccessConstraint hooks from UI state
```
