```ts
const sessionPinnedAtField: FieldKey<SessionDigest, number>;

class SessionPinService {
  readonly pinned: ShallowReactive<ReadonlyMap<SessionId, number>>;
  readonly host: SyncedRecordHost<number>;
  get(id: SessionId): number | undefined;
  isPinned(id: SessionId): boolean;
  pin(id: SessionId): void; // Idempotently pin an active session
  unpin(id: SessionId): void;
}

class UiSessionPinService {
  readonly pinned: ComputedRef<ReadonlyMap<SessionId, number>>;
  pinnedAt(id: SessionId): number | undefined;
  isPinned(id: SessionId): boolean;
  pin(id: SessionId): void;
  unpin(id: SessionId): void;
}
```
