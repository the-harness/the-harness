import { optionalInject } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import type { SessionId } from "@harness/session-manager/types";
import { StateSyncClientService } from "@harness/state-sync";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { computed, shallowReactive, watch, type ComputedRef } from "vue";
import { SessionListRpcContract, SessionListStateSyncContract } from "../contract.ts";
import type { SessionListBucket, SessionListCursor, SessionListItem } from "../types.ts";

export { SessionListRpcContract, SessionListStateSyncContract } from "../contract.ts";
export { default as SessionsPanel } from "./SessionsPanel.vue";
export * from "../types.ts";

const INITIAL_BUCKET_PAGE_SIZE = 5;
const LOAD_MORE_BUCKET_PAGE_SIZE = 10;

export interface SessionListBucketView {
  readonly items: readonly SessionListItem[];
  readonly loading: boolean;
  readonly hasMore: boolean;
  readonly remainingCount: number;
  readonly canShowLess: boolean;
}

interface InternalBucketRecord {
  initialized: boolean;
  loading: boolean;
  hasMore: boolean;
  remainingCount: number;
  nextCursor?: SessionListCursor;
  items: SessionListItem[];
}

function compareGroupItems(a: SessionListItem, b: SessionListItem): number {
  const aPinned = a.pinnedAt !== undefined;
  const bPinned = b.pinnedAt !== undefined;
  if (aPinned && bPinned) return (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0);
  if (aPinned !== bPinned) return aPinned ? -1 : 1;
  if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
  return b.id.localeCompare(a.id);
}

export class UiSessionListService {
  private readonly sync = optionalInject(StateSyncClientService)?.use(SessionListStateSyncContract);
  private readonly rpc = optionalInject(RpcClientService)?.use(SessionListRpcContract);
  private readonly buckets = shallowReactive(new Map<string, InternalBucketRecord>());
  private readonly resolved = shallowReactive(new Map<SessionId, SessionListItem>());
  private readonly inFlight = new Map<string, Promise<void>>();
  private readonly removedIds: ComputedRef<ReadonlySet<SessionId>>;

  readonly synced: ComputedRef<boolean>;
  readonly hotItems: ComputedRef<readonly SessionListItem[]>;
  readonly pinnedItems: ComputedRef<readonly SessionListItem[]>;

  constructor() {
    this.synced = computed(() => this.sync?.hotItems.synced ?? true);
    this.removedIds = computed(() => new Set(this.sync?.removedIds.items ?? []));
    this.hotItems = computed(() => {
      const removed = this.removedIds.value;
      return (this.sync?.hotItems.items ?? []).filter((item) => !removed.has(item.id));
    });
    this.pinnedItems = computed(() =>
      this.hotItems.value
        .filter((item) => item.pinnedAt !== undefined && item.parentId === undefined)
        .toSorted((a, b) => (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0)),
    );

    watch(
      () => this.sync?.removedIds.items.length ?? 0,
      () => {
        const removed = this.removedIds.value;
        if (removed.size === 0) return;
        for (const id of removed) {
          this.resolved.delete(id);
        }
        for (const record of this.buckets.values()) {
          if (record.items.some((item) => removed.has(item.id))) {
            record.items = record.items.filter((item) => !removed.has(item.id));
          }
        }
      },
    );
  }

  private getOrCreateRecord(key: string): InternalBucketRecord {
    let record = this.buckets.get(key);
    if (!record) {
      record = shallowReactive<InternalBucketRecord>({
        initialized: false,
        loading: false,
        hasMore: false,
        remainingCount: 0,
        items: [],
      });
      this.buckets.set(key, record);
    }
    return record;
  }

  bucket(target: SessionListBucket): SessionListBucketView {
    const removed = this.removedIds.value;
    const merged = new Map<SessionId, SessionListItem>();

    const record = this.buckets.get(target.key());
    if (record) {
      for (const item of record.items) {
        if (!removed.has(item.id)) merged.set(item.id, item);
      }
    }
    for (const item of this.resolved.values()) {
      if (!removed.has(item.id) && target.matches(item)) {
        merged.set(item.id, item);
      }
    }
    // Hot items always take precedence for live status, title, pin, and recency.
    for (const item of this.hotItems.value) {
      if (target.matches(item)) {
        merged.set(item.id, item);
      }
    }

    return {
      items: [...merged.values()].sort(compareGroupItems),
      loading: record?.loading ?? false,
      hasMore: record?.hasMore ?? false,
      remainingCount: record?.remainingCount ?? 0,
      canShowLess: (record?.items.length ?? 0) > INITIAL_BUCKET_PAGE_SIZE,
    };
  }

  item(id: SessionId): SessionListItem | undefined {
    if (this.removedIds.value.has(id)) return undefined;
    const hot = this.hotItems.value.find((item) => item.id === id);
    if (hot) return hot;
    const resolved = this.resolved.get(id);
    if (resolved) return resolved;
    for (const record of this.buckets.values()) {
      const found = record.items.find((item) => item.id === id);
      if (found) return found;
    }
    return undefined;
  }

  async ensure(target: SessionListBucket): Promise<void> {
    const key = target.key();
    const record = this.getOrCreateRecord(key);
    if (record.initialized) return;
    return this.fetchPage(key, target, record, undefined, INITIAL_BUCKET_PAGE_SIZE, true);
  }

  async loadMore(target: SessionListBucket): Promise<void> {
    const key = target.key();
    const record = this.getOrCreateRecord(key);
    if (!record.initialized) {
      return this.ensure(target);
    }
    if (!record.hasMore || !record.nextCursor) return;
    return this.fetchPage(
      key,
      target,
      record,
      record.nextCursor,
      LOAD_MORE_BUCKET_PAGE_SIZE,
      false,
    );
  }

  showLess(target: SessionListBucket): void {
    const record = this.buckets.get(target.key());
    if (!record || record.items.length <= INITIAL_BUCKET_PAGE_SIZE) return;
    const trimmedCount = record.items.length - INITIAL_BUCKET_PAGE_SIZE;
    const kept = record.items.slice(0, INITIAL_BUCKET_PAGE_SIZE);
    const last = kept[kept.length - 1];
    record.items = kept;
    record.remainingCount += trimmedCount;
    record.hasMore = true;
    record.nextCursor = last ? { updatedAt: last.updatedAt, id: last.id } : undefined;
  }

  async resolve(id: SessionId): Promise<SessionListItem | undefined> {
    const cached = this.item(id);
    if (cached) return cached;
    if (!this.rpc) return undefined;
    const ancestors = await this.rpc.resolveAncestors({ id });
    for (const item of ancestors) {
      this.resolved.set(item.id, item);
    }
    return ancestors[ancestors.length - 1];
  }

  private async fetchPage(
    key: string,
    bucket: SessionListBucket,
    record: InternalBucketRecord,
    cursor: SessionListCursor | undefined,
    limit: number,
    replace: boolean,
  ): Promise<void> {
    const inflightKey = `${key}:${cursor ? `${cursor.updatedAt}:${cursor.id}` : "init"}`;
    const existing = this.inFlight.get(inflightKey);
    if (existing) return existing;

    const task = (async () => {
      if (!this.rpc) {
        record.initialized = true;
        return;
      }
      record.loading = true;
      try {
        const page = await this.rpc.listBucket({ bucket, cursor, limit });
        if (replace) {
          record.items = [...page.items];
        } else {
          const seen = new Set(record.items.map((item) => item.id));
          const appended = page.items.filter((item) => !seen.has(item.id));
          record.items = [...record.items, ...appended];
        }
        record.nextCursor = page.nextCursor;
        record.hasMore = page.hasMore;
        record.remainingCount = page.remainingCount;
        record.initialized = true;
      } finally {
        record.loading = false;
        this.inFlight.delete(inflightKey);
      }
    })();

    this.inFlight.set(inflightKey, task);
    return task;
  }
}
