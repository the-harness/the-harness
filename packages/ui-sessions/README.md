```ts
// @harness/ui-sessions and @harness/ui-sessions/types re-export:
// - SessionDigest, SessionOriginField (@harness/session-digest/types)
// - SessionDigestStateSyncContract, SessionDigestRpcContract (@harness/session-digest/contract)
// - SessionsStateSyncContract, SessionsRpcContract (@harness/session-manager/contract)
// - SessionTitleRpcContract (@harness/session-title/contract)

interface SessionView {
  readonly id: SessionId;
  readonly workspaceId: WorkspaceId;
  readonly parentId?: SessionId;
  readonly title: string; // Falls back to label when untitled, then "New conversation"
  readonly label?: string; // Provided by hooks.label; shown in session list when no status description exists
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly modelId?: string;
  readonly presetId?: AgentPresetId;
  readonly draft?: true; // Draft before first run; preset can be switched
  readonly digest: SessionDigest;
}

const SessionsStateSyncContract: StateSyncContract<{
  readonly items: StateSyncArrayEndpoint<z.ZodType<SessionInfo>>; // Read-only; mutations go through SessionsRpcContract
}>

const SessionsRpcContract: RpcContract<{
  create: { id?: SessionId; parentId?: SessionId; draft?: true } => void;
  remove: { id: SessionId } => void;
}>

// Extensible interface: label, open, open-in-tab, and remove hooks for sessions
interface UiSessionsHooks {
  readonly label: HookSlot<SessionDigest, string | undefined>; // Provide category label from session digest
  readonly open: HookSlot<SessionView, boolean | void>; // Fired when opening from session list; return true to intercept, otherwise next runs default open
  readonly openTab: HookSlot<SessionView, boolean | void>; // Fired when opening in a new tab; return true to intercept, otherwise next runs default open
  readonly remove: HookSlot<SessionId, void>; // Fired when a session is deleted locally or removed from synced catalog, to release UI state
}

class UiSessionsService {
  readonly menu: Menu<SessionMenuContext, "actions" | "destructive">; // Session tree menu; groups define defaults, extension contributions are scoped
  readonly activeId: Ref<SessionId | "">; // Active session ID in current window; persisted as local preference (LocalSync), falls back to current if missing after catalog sync
  readonly sessions: ComputedRef<readonly SessionView[]>; // All sessions, including child sessions
  readonly synced: ComputedRef<boolean>; // Whether initial StateSync has completed for session list
  readonly topLevel: ComputedRef<readonly SessionView[]>; // Top-level sessions; child sessions are nested under parents in the list
  readonly current: ComputedRef<SessionView | undefined>;
  readonly hooks: UiSessionsHooks;
  newSession(workspaceId?: WorkspaceId): SessionId; // Request backend creation and activate; returns session ID
  openDraft(workspaceId?: WorkspaceId): SessionId; // Reuse existing draft in target workspace or create and activate a new one; returns session ID
  whenCurrent(id: SessionId, callback: () => void): void; // Invoke callback once after session becomes current and DOM updates; cancelled if another session becomes current first
  renameSession(id: SessionId, title: string): void;
  removeSession(id: SessionId): void; // Delete session and clean up its session storage bucket
  removeWorkspaceSessions(workspaceId: WorkspaceId): void; // Delete all sessions under the specified Workspace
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

```
