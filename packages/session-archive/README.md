```ts
// @harness/session-archive/types
interface ArchivedSessionItem {
  readonly id: SessionId;
  readonly workspaceId: WorkspaceId;
  readonly parentId?: SessionId;
  readonly title: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly archivedAt: number;
}

interface ArchiveCursor {
  readonly archivedAt: number;
  readonly id: SessionId;
}

interface ArchivePage {
  readonly items: readonly ArchivedSessionItem[];
  readonly nextCursor?: ArchiveCursor;
  readonly hasMore: boolean;
}

const SessionArchiveRpcContract: RpcContract<{
  list: { cursor?: ArchiveCursor; limit?: number; query?: string } => ArchivePage;
  archive: { id: SessionId } => void;
  unarchive: { id: SessionId } => void;
}>;

// @harness/session-archive
interface SessionArchiveServiceHooks {
  readonly archive: HookSlot<SessionId>;
  readonly unarchive: HookSlot<SessionId>;
}

class SessionArchiveService {
  readonly hooks: SessionArchiveServiceHooks;
  isArchived(id: SessionId): Promise<boolean>;
  archive(id: SessionId): void;
  unarchive(id: SessionId): void;
  delete(id: SessionId): void;
  list(options?: ListArchivedOptions): Promise<ArchivePage>;
}

// @harness/session-archive/ui
interface SessionArchiveHooks {
  readonly archive: HookSlot<SessionId, void>;
}

class UiSessionArchiveService {
  readonly hooks: SessionArchiveHooks;
  useArchived(): ArchivedSessionsState;
  archive(id: SessionId): void;
  unarchive(id: SessionId): Promise<void>;
  buildMenuItems(node: TreeNode | undefined, base: readonly MenuItem[]): readonly MenuItem[];
}
```
