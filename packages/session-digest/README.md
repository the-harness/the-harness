```ts
// @harness/session-digest/types
class SessionDigest extends ExtensibleFields {}
// Extensible interface: subclass with @variant("<author>:<package>:<name>") to describe how a session was created
class SessionOrigin extends ExtensibleVariants {
  inheritsParentAccess(): boolean; // false by default; true makes the parent session an AccessResource parent
}
const SessionOriginField: FieldKey<SessionDigest, SessionOrigin>;
const sessionWorkspaceIdField: FieldKey<SessionDigest, WorkspaceId>;
const sessionParentIdField: FieldKey<SessionDigest, SessionId>; // Advisory parent hint
const sessionCreatedAtField: FieldKey<SessionDigest, number>;
const sessionUpdatedAtField: FieldKey<SessionDigest, number>;

// @harness/session-digest
interface SessionDigestStoreHooks {
  readonly update: HookSlot<{ readonly id: SessionId; readonly digest: SessionDigest }>;
}

class SessionDigestStore {
  readonly hooks: SessionDigestStoreHooks;
  readonly digests: ShallowReactive<ReadonlyMap<SessionId, SessionDigest>>;
  readonly host: SyncedRecordHost<Record<string, unknown>>;
  get(sessionId: SessionId): SessionDigest;
  load(sessionId: SessionId): Promise<SessionDigest | undefined>;
  loadMany(ids: readonly SessionId[]): Promise<ReadonlyMap<SessionId, SessionDigest>>;
  findByField<TValue extends string | number>(key: FieldKey<SessionDigest, TValue>, value: TValue): Promise<readonly SessionId[]>;
  evict(sessionId: SessionId): void;
  delete(sessionId: SessionId): void;
  flush(): Promise<void>;
}

class SessionDigestService {
  readonly id: SessionId;
  readonly digest: SessionDigest;
  get<TValue>(key: FieldKey<SessionDigest, TValue>): TValue | undefined;
  has<TValue>(key: FieldKey<SessionDigest, TValue>): boolean;
  set<TValue>(key: FieldKey<SessionDigest, TValue>, value: TValue): this;
  delete<TValue>(key: FieldKey<SessionDigest, TValue>): boolean;
}

// @harness/session-digest/ui
class UiSessionDigestService {
  readonly synced: ComputedRef<boolean>;
  readonly hooks: UiSessionDigestHooks;
  get(id: SessionId): SessionDigest;
  ensure(ids: readonly SessionId[]): Promise<void>;
  workspaceId(id: SessionId): WorkspaceId;
  parentId(id: SessionId): SessionId | undefined;
  createdAt(id: SessionId): number;
  updatedAt(id: SessionId): number;
  label(id: SessionId): string | undefined;
  init(id: SessionId, workspaceId: WorkspaceId): Promise<void>;
}
```
