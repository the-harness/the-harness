```ts
interface SessionDraftHooks {
  readonly mark: HookSlot<SessionId>;
  readonly undraft: HookSlot<SessionId>; // Handlers may throw to refuse undraft
}

class SessionDraftService {
  readonly hooks: SessionDraftHooks;
  readonly drafts: ShallowReactive<ReadonlyMap<SessionId, WorkspaceId | undefined>>;
  readonly host: SyncedRecordHost<WorkspaceId | null>;
  isDraft(id: SessionId): boolean;
  findByWorkspace(workspaceId: WorkspaceId): SessionId | undefined;
  mark(id: SessionId, workspaceId?: WorkspaceId): void;
  undraft(id: SessionId): void;
  delete(id: SessionId): void;
}

// @harness/session-draft/ui
class UiSessionDraftService {
  readonly synced: ComputedRef<boolean>;
  readonly drafts: ComputedRef<ReadonlyMap<SessionId, WorkspaceId | undefined>>;
  isDraft(id: SessionId): boolean;
  findByWorkspace(workspaceId: WorkspaceId): SessionId | undefined;
  mark(id: SessionId, workspaceId?: WorkspaceId): Promise<void>;
  undraft(id: SessionId): Promise<void>;
}
```
