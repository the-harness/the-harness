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
  readonly undraft: HookSlot<SessionId>; // Fired when a draft becomes a regular session; handlers may throw to refuse it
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
  parentOf(id: SessionId): SessionId | undefined; // Synchronous parent lookup across active and archived sessions
}

// @harness/session-manager/setups
const useSessionBranchRemoveHook: () => void; // Deletes the session's tree branch and collects unreachable nodes when a session is removed

// @harness/session-manager/access
class SessionAccessResource extends AccessResource {
  readonly sessionId: SessionId;
}
class SessionCreatorAccessConstraint extends AccessConstraint {
  override covers(tighter: AccessConstraint): boolean; // Always false: indexical to the caller principal
}
class SessionReadCapability extends AccessCapability {}
class SessionPromptCapability extends AccessCapability {} // Implies SessionRead
class SessionControlCapability extends AccessCapability {} // Implies SessionPrompt, SessionRead
class SessionManageCapability extends AccessCapability {} // Implies SessionControl, SessionPrompt, SessionRead
class SessionCreateCapability extends AccessCapability {} // Orthogonal; implies only itself

// @harness/session-manager/types exports SessionId, ArchivedSessionRecord, SessionInfo
// @harness/session-manager/contract exports SessionsStateSyncContract, SessionsRpcContract

// @harness/session-manager/ui
// Extensible interface: open, open-in-tab, and remove hooks for sessions
interface UiSessionManagerHooks {
  readonly open: HookSlot<SessionId, boolean | void>;
  readonly openTab: HookSlot<SessionId, boolean | void>;
  readonly remove: HookSlot<SessionId, void>;
}

interface UiSessionCreateOptions {
  readonly id?: SessionId;
  readonly parentId?: SessionId;
  readonly draft?: true;
  readonly activate?: boolean; // Defaults to true
}

interface SessionMenuContext {
  readonly node?: TreeNode;
  readonly workspaceId?: WorkspaceId;
  readonly canCollapse: boolean;
  readonly createConversation: () => void;
  readonly open: () => void;
  readonly runAction: (action: TreeAction) => void;
  readonly openFolder?: () => void;
  readonly collapseAll: () => void;
}

class UiSessionManagerService {
  readonly shortcuts: KeybindingHandle<{ readonly rename: ... }> | undefined;
  readonly menu: Menu<SessionMenuContext, "actions" | "destructive">;
  readonly activeId: Ref<SessionId | "">; // Persisted in UiStorageService ("core:ui-sessions:local")
  readonly sessions: ComputedRef<readonly SessionInfo[]>;
  readonly synced: ComputedRef<boolean>;
  readonly topLevel: ComputedRef<readonly SessionInfo[]>;
  readonly current: ComputedRef<SessionInfo | undefined>;
  readonly hooks: UiSessionManagerHooks;
  create(options?: UiSessionCreateOptions): SessionId;
  waitCreated(id: SessionId): Promise<void>;
  whenCurrent(id: SessionId, callback: () => void): void;
  undraft(id: SessionId): Promise<void>;
  open(id: SessionId): void;
  openTab(id: SessionId): void;
  remove(id: SessionId): void;
  removeMany(ids: readonly SessionId[]): void;
}
```
