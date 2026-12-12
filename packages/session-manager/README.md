```ts
type SessionId = Branded<"SessionId">;

interface ArchivedSessionRecord {
  readonly id: SessionId;
  readonly parentId?: SessionId;
  readonly archivedAt?: number; // Set when independently archived; undefined when cascade-archived with an ancestor
}

interface Session {
  readonly id: SessionId;
  readonly parentId?: SessionId; // Parent session (e.g. Sidechat, subagent); immutable after creation
  readonly draft?: true; // Whether this is an uncommitted draft session
  readonly scope: Scope;
}

interface SessionInfo {
  readonly id: SessionId;
  readonly parentId?: SessionId;
  readonly draft?: true;
}

interface SessionSetupInput {
  readonly id: SessionId;
  readonly scope: Scope; // Scope of this session
}

interface SessionManagerHooks {
  readonly setup: HookSlot<SessionSetupInput>; // Runs as DI setup for each active session Scope; reruns on registration changes while preserving re-provided service instances
  readonly remove: HookSlot<SessionId>; // Fired when a session is removed (child sessions cleaned up recursively)
  readonly archive: HookSlot<SessionId>; // Fired when a session is archived
  readonly unarchive: HookSlot<SessionId>; // Fired when a session is unarchived
}

interface CreateSessionInput {
  readonly id?: SessionId; // Defaults to a generated UUID
  readonly parentId?: SessionId;
  readonly draft?: boolean;
}

class SessionManager {
  readonly hooks: SessionManagerHooks;
  readonly sessions: ShallowReactive<ReadonlyMap<SessionId, Session>>;
  readonly host: SyncedArrayHost<SessionInfo>;
  create(input?: CreateSessionInput): Promise<SessionId>; // Persist session and create Scope
  undraft(id: SessionId): void; // Clear draft flag; no-op for non-draft sessions
  loadArchived(): Promise<readonly ArchivedSessionRecord[]>; // Load archived sessions on demand
  archive(id: SessionId): void; // Archive session and descendants and dispose Scope; drafts are deleted directly
  unarchive(id: SessionId): Promise<void>; // Restore self-archived session without archived ancestors, along with cascade-archived descendants, and rebuild Scope
  remove(id: SessionId): Promise<void>; // Delete session along with child sessions (covers both active and archived)
}

// @harness/session-manager/types exports SessionId, ArchivedSessionRecord, SessionInfo
// @harness/session-manager/contract exports SessionsStateSyncContract, SessionsRpcContract
```
