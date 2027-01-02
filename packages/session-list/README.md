```ts
// Extensible interface: subclass with @variant to define a session list bucket.
// Built-in extensions: WorkspaceSessionBucket, UngroupedSessionBucket, ChildrenSessionBucket.
abstract class SessionListBucket extends ExtensibleVariants {
  abstract key(): string;
  abstract matches(item: SessionListItem): boolean;
}

interface SessionListHooks {
  readonly shouldList: HookSlot<SessionId, Promise<boolean> | boolean>;
}

class SessionListService {
  readonly hooks: SessionListHooks;
  sync(id: SessionId): Promise<void>; // Re-evaluates shouldList and upserts or removes the index entry
  remove(id: SessionId): void;
  refresh(): void;
  listBucket(bucket: SessionListBucket, options?: ListBucketOptions): Promise<SessionListPage>; // SQLite cursor-paginated slice
  resolveAncestors(id: SessionId): Promise<readonly SessionListItem[]>; // Ancestor chain for revealing cold sessions
}

// @harness/session-list/ui
class UiSessionListService {
  readonly synced: ComputedRef<boolean>;
  readonly hotItems: ComputedRef<readonly SessionListItem[]>;
  readonly pinnedItems: ComputedRef<readonly SessionListItem[]>;
  bucket(target: SessionListBucket): SessionListBucketView; // Merged hot, paged, and resolved items
  item(id: SessionId): SessionListItem | undefined;
  ensure(target: SessionListBucket): Promise<void>;
  loadMore(target: SessionListBucket): Promise<void>;
  showLess(target: SessionListBucket): void;
  resolve(id: SessionId): Promise<SessionListItem | undefined>;
}
```
