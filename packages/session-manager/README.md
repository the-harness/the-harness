```ts
type SessionId = Branded<"SessionId">;

interface SessionManagerHooks {
  readonly create: HookSlot<SessionId, Promise<void> | void>; // Fired after persisting a new session; throwing rolls back
  readonly remove: HookSlot<SessionId>; // Fired synchronously when a single session is removed (flat, no cascade)
}

class SessionManager {
  readonly hooks: SessionManagerHooks;
  exists(id: SessionId): Promise<boolean>; // Point existence check backed by SQLite with a bounded hot cache
  create(id?: SessionId): Promise<SessionId>; // Persist session id and run hooks.create
  remove(id: SessionId): void; // Synchronously delete session id and run hooks.remove
}

// @harness/session-manager/setups
const useSessionsRpcHandlers: () => void; // Registers SessionsRpcContract handlers
const useSessionBranchRemoveHook: () => void; // Deletes the session's tree branch when a session is removed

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

// @harness/session-manager/types exports SessionId
// @harness/session-manager/contract exports SessionsRpcContract

// @harness/session-manager/ui
// Extensible interface: open, open-in-tab, and remove hooks for sessions
interface UiSessionManagerHooks {
  readonly open: HookSlot<SessionId, boolean | void>;
  readonly openTab: HookSlot<SessionId, boolean | void>;
  readonly remove: HookSlot<SessionId, void>;
}

interface UiSessionCreateOptions {
  readonly id?: SessionId;
  readonly activate?: boolean; // Defaults to true
}

class UiSessionManagerService {
  readonly shortcuts: KeybindingHandle<{ readonly rename: ... }> | undefined;
  readonly menu: Menu<SessionMenuContext, "actions" | "destructive">;
  readonly activeId: Ref<SessionId | undefined>; // Persisted in UiStorageService ("core:ui-sessions:local")
  readonly hooks: UiSessionManagerHooks;
  create(options?: UiSessionCreateOptions): SessionId;
  waitCreated(id: SessionId): Promise<void>;
  open(id: SessionId): void;
  openTab(id: SessionId): void;
  remove(id: SessionId): void;
}
```
