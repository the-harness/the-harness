```ts
interface ArchivedSessionSummary {
  readonly id: SessionId;
  readonly workspaceId: WorkspaceId;
  readonly parentId?: SessionId;
  readonly title: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

interface ArchivedSessionView {
  readonly session: ArchivedSessionSummary;
  readonly archivedAt?: number;
}

const SessionArchiveStateSyncContract: StateSyncContract<{
  readonly items: StateSyncArrayEndpoint<z.ZodType<ArchivedSessionRecord>>; // On-demand synced list of archived sessions
}>

const SessionArchiveRpcContract: RpcContract<{
  archive: { id: string } => void;
  unarchive: { id: string } => void;
  remove: { id: string } => void;
}>

// Backend DI service: manages archived session sync state and archive/unarchive/remove operations
class SessionArchiveService {
  readonly host: SyncedArrayHost<ArchivedSessionRecord>;
  refresh(): Promise<void>;
  archive(id: string): void;
  unarchive(id: string): Promise<void>;
  remove(id: string): Promise<void>;
}

interface SessionArchiveHooks {
  readonly archive: HookSlot<string, void>; // Fired when archiving a session; can clean up frontend state before Scope disposal
}

interface ArchivedSessionsState {
  readonly items: ComputedRef<readonly ArchivedSessionView[]>;
  readonly synced: ComputedRef<boolean>; // Whether the initial archived list snapshot is ready
}

// Frontend DI service: subscribes to archived list on demand and dispatches archive/unarchive/remove RPCs
// @harness/session-archive/ui
class UiSessionArchiveService {
  readonly hooks: SessionArchiveHooks;
  useArchived(): ArchivedSessionsState; // Subscribe to archived sessions on demand in current EffectScope
  archive(id: string): void;
  unarchive(id: string): Promise<void>; // Rejects on failure; UI displays error
  remove(id: string): Promise<void>; // Permanently delete an archived session; rejects on failure
  buildMenuItems(node: TreeNode | undefined, base: readonly MenuItem[]): readonly MenuItem[]; // Build session context-menu archive items
}
```
