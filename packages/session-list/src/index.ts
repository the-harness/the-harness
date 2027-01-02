import { brand } from "@harness/brand";
import { inject, onServiceInit, optionalInject } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import { SessionDigestStore } from "@harness/session-digest";
import {
  sessionCreatedAtField,
  sessionParentIdField,
  sessionUpdatedAtField,
  sessionWorkspaceIdField,
} from "@harness/session-digest/types";
import { SessionManager, type SessionId } from "@harness/session-manager";
import { SessionPinService } from "@harness/session-pin";
import { SessionStatusHostService } from "@harness/session-status";
import { sessionStatusField, type SessionStatusView } from "@harness/session-status/types";
import { sessionTitleField } from "@harness/session-title";
import { SqliteService } from "@harness/sqlite";
import { SyncedArrayHost, watchPublish } from "@harness/state-sync";
import { WorkspaceCatalog } from "@harness/workspace-catalog";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { onScopeDispose } from "reactivity";
import { sessionListEntriesTable } from "./schema.ts";
import {
  ChildrenSessionBucket,
  UngroupedSessionBucket,
  WorkspaceSessionBucket,
  type SessionListBucket,
  type SessionListCursor,
  type SessionListItem,
  type SessionListPage,
} from "./types.ts";

export * from "./types.ts";

const DEFAULT_WORKSPACE_ID = brand<WorkspaceId>("default");
const DEFAULT_TITLE = "New conversation";
const MAX_RECENT_HOT_IDS = 50;

interface EntryRow {
  readonly id: string;
  readonly workspace_id: string | null;
  readonly parent_id: string | null;
  readonly sort_at: number;
}

interface ParentRow {
  readonly parent_id: string;
}

export interface ListBucketOptions {
  readonly cursor?: SessionListCursor;
  readonly limit?: number;
  readonly canRead?: (id: SessionId) => boolean;
}

export interface SessionListHooks {
  readonly shouldList: HookSlot<SessionId, Promise<boolean> | boolean>;
}

function compareByRecency(a: SessionListItem, b: SessionListItem): number {
  if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
  return b.id.localeCompare(a.id);
}

function sameStatus(a: SessionStatusView | undefined, b: SessionStatusView | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.icon === b.icon &&
    a.color === b.color &&
    a.pulse === b.pulse &&
    a.tooltip === b.tooltip &&
    a.badge === b.badge &&
    a.description === b.description
  );
}

function sameItem(a: SessionListItem, b: SessionListItem): boolean {
  return (
    a.id === b.id &&
    a.parentId === b.parentId &&
    a.workspaceId === b.workspaceId &&
    a.title === b.title &&
    a.updatedAt === b.updatedAt &&
    a.pinnedAt === b.pinnedAt &&
    a.hasChildren === b.hasChildren &&
    sameStatus(a.status, b.status)
  );
}

export class SessionListService {
  readonly hooks: SessionListHooks = {
    shouldList: new HookSlot(),
  };

  private readonly sqlite = inject(SqliteService);
  private readonly sessions = inject(SessionManager);
  private readonly digests = inject(SessionDigestStore);
  private readonly pins = optionalInject(SessionPinService);
  private readonly statuses = optionalInject(SessionStatusHostService);
  private readonly workspaces = optionalInject(WorkspaceCatalog);

  readonly hotHost = new SyncedArrayHost<SessionListItem>();
  readonly removedHost = new SyncedArrayHost<SessionId>({ getId: (id) => id });

  private readonly recentHotIds: SessionId[] = [];
  private initialized = false;
  private refreshScheduled = false;
  private disposed = false;

  constructor() {
    onScopeDispose(() => {
      this.disposed = true;
    });

    watchPublish(
      () => {
        for (const ws of this.workspaces?.items ?? []) {
          ws.id;
        }
        for (const [id, status] of this.statuses?.active.items ?? []) {
          id;
          status;
        }
      },
      () => {
        if (!this.initialized) return;
        this.refresh();
      },
    );

    onServiceInit(async () => {
      await this.sqlite.ensureTable(sessionListEntriesTable);
      if (this.disposed) return;
      const recentRows = await this.sqlite.read<EntryRow>(
        "SELECT id, workspace_id, parent_id, sort_at FROM session_list_entries ORDER BY sort_at DESC, id DESC LIMIT ?",
        MAX_RECENT_HOT_IDS,
      );
      if (this.disposed) return;
      this.recentHotIds.splice(
        0,
        this.recentHotIds.length,
        ...recentRows.map((row) => brand<SessionId>(row.id)),
      );
      this.initialized = true;
      await this.refreshHot();
    });
  }

  async sync(id: SessionId): Promise<void> {
    if (this.disposed) return;
    const exists = await this.sessions.exists(id);
    if (this.disposed) return;
    const allowed = exists && (await this.hooks.shouldList.run(id, () => true));
    if (this.disposed) return;
    if (!allowed) {
      this.remove(id);
      return;
    }

    const digest = (await this.digests.load(id)) ?? this.digests.digests.get(id);
    if (this.disposed) return;
    const workspaceId = digest?.get(sessionWorkspaceIdField) ?? null;
    const parentId = digest?.get(sessionParentIdField) ?? null;
    const createdAt = digest?.get(sessionCreatedAtField) ?? 0;
    const sortAt = digest?.get(sessionUpdatedAtField) ?? createdAt;

    this.sqlite.write(
      `INSERT INTO session_list_entries (id, workspace_id, parent_id, sort_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         workspace_id = excluded.workspace_id,
         parent_id = excluded.parent_id,
         sort_at = excluded.sort_at`,
      id,
      workspaceId,
      parentId,
      sortAt,
    );

    const removedIdx = this.removedHost.items.indexOf(id);
    if (removedIdx !== -1) this.removedHost.items.splice(removedIdx, 1);

    this.markHot(id);
    this.refresh();
  }

  remove(id: SessionId): void {
    if (this.disposed) return;
    this.sqlite.write("DELETE FROM session_list_entries WHERE id = ?", id);
    const hotIdx = this.recentHotIds.indexOf(id);
    if (hotIdx !== -1) this.recentHotIds.splice(hotIdx, 1);
    if (!this.removedHost.items.includes(id)) {
      this.removedHost.items.push(id);
    }
    this.refresh();
  }

  refresh(): void {
    if (this.disposed || !this.initialized || this.refreshScheduled) return;
    this.refreshScheduled = true;
    queueMicrotask(() => {
      this.refreshScheduled = false;
      if (this.disposed) return;
      void this.refreshHot();
    });
  }

  async refreshHot(): Promise<void> {
    if (this.disposed || !this.initialized) return;
    const candidateIds = new Set<SessionId>(this.recentHotIds);
    for (const id of this.pins?.pinned.keys() ?? []) {
      candidateIds.add(id);
    }
    for (const rawId of this.statuses?.active.items.keys() ?? []) {
      candidateIds.add(brand<SessionId>(rawId));
    }

    if (candidateIds.size === 0) {
      if (this.hotHost.items.length > 0) this.hotHost.items.splice(0, this.hotHost.items.length);
      return;
    }

    const entryMap = await this.loadEntries([...candidateIds]);
    if (this.disposed) return;
    // Include ancestor chains of hot entries so tree reveal works immediately.
    const frontier = [...entryMap.values()];
    const visited = new Set<SessionId>(entryMap.keys());
    while (frontier.length > 0) {
      const parentIds: SessionId[] = [];
      for (const row of frontier) {
        if (row.parent_id !== null) {
          const pid = brand<SessionId>(row.parent_id);
          if (!visited.has(pid)) {
            visited.add(pid);
            parentIds.push(pid);
          }
        }
      }
      frontier.length = 0;
      if (parentIds.length > 0) {
        const parents = await this.loadEntries(parentIds);
        if (this.disposed) return;
        for (const [pid, row] of parents) {
          entryMap.set(pid, row);
          frontier.push(row);
        }
      }
    }

    const ids = [...entryMap.keys()];
    if (ids.length === 0) {
      if (this.hotHost.items.length > 0) this.hotHost.items.splice(0, this.hotHost.items.length);
      return;
    }

    const childParents = await this.findParentsWithChildren(ids);
    if (this.disposed) return;
    const knownWorkspaces = this.knownWorkspaceSet();
    await this.digests.loadMany(ids);
    if (this.disposed) return;

    const nextHot: SessionListItem[] = [];
    for (const [id, row] of entryMap) {
      const item = this.buildItemFromRow(id, row, childParents.has(id), knownWorkspaces);
      nextHot.push(item);
    }
    nextHot.sort(compareByRecency);

    const prevHot = this.hotHost.items;
    if (
      prevHot.length === nextHot.length &&
      prevHot.every((item, index) => sameItem(item, nextHot[index]!))
    ) {
      return;
    }
    this.hotHost.items.splice(0, prevHot.length, ...nextHot);
  }

  async listBucket(
    bucket: SessionListBucket,
    options: ListBucketOptions = {},
  ): Promise<SessionListPage> {
    const limit = Math.min(Math.max(options.limit ?? 20, 1), 100);
    const canRead = options.canRead;
    const knownWorkspaces = this.knownWorkspaceSet();
    const excludeTopLevel = new Set<SessionId>(this.pins?.pinned.keys() ?? []);

    const items: SessionListItem[] = [];
    let cursor = options.cursor;
    let remainingCount = 0;

    if (
      bucket instanceof WorkspaceSessionBucket ||
      bucket instanceof UngroupedSessionBucket ||
      bucket instanceof ChildrenSessionBucket
    ) {
      const batchSize = Math.max(limit * 2, 40);
      let hasMore = false;
      const whereParts: string[] = [];
      const baseParams: Array<string | number | null> = [];

      if (bucket instanceof WorkspaceSessionBucket) {
        whereParts.push("parent_id IS NULL");
        if (bucket.workspaceId === DEFAULT_WORKSPACE_ID) {
          whereParts.push("(workspace_id = ? OR workspace_id IS NULL)");
          baseParams.push(DEFAULT_WORKSPACE_ID);
        } else {
          whereParts.push("workspace_id = ?");
          baseParams.push(bucket.workspaceId);
        }
      } else if (bucket instanceof UngroupedSessionBucket) {
        whereParts.push("parent_id IS NULL");
        const wsList = [...knownWorkspaces];
        if (wsList.length > 0) {
          whereParts.push(
            `(workspace_id IS NULL OR workspace_id NOT IN (${wsList.map(() => "?").join(", ")}))`,
          );
          baseParams.push(...wsList);
        }
      } else {
        whereParts.push("parent_id = ?");
        baseParams.push(bucket.parentId);
      }

      if (!(bucket instanceof ChildrenSessionBucket) && excludeTopLevel.size > 0) {
        const excluded = [...excludeTopLevel];
        whereParts.push(`id NOT IN (${excluded.map(() => "?").join(", ")})`);
        baseParams.push(...excluded);
      }

      while (items.length <= limit) {
        const pageWhere = [...whereParts];
        const params = [...baseParams];
        if (cursor) {
          pageWhere.push("(sort_at < ? OR (sort_at = ? AND id < ?))");
          params.push(cursor.updatedAt, cursor.updatedAt, cursor.id);
        }
        const rows = await this.sqlite.read<EntryRow>(
          `SELECT id, workspace_id, parent_id, sort_at FROM session_list_entries
           WHERE ${pageWhere.join(" AND ")}
           ORDER BY sort_at DESC, id DESC
           LIMIT ?`,
          ...params,
          batchSize,
        );
        if (rows.length === 0) break;

        const rowIds = rows.map((r) => brand<SessionId>(r.id));
        const preCached = new Set(rowIds.filter((id) => this.digests.digests.has(id)));
        await this.digests.loadMany(rowIds);
        const childParents = await this.findParentsWithChildren(rowIds);

        for (const row of rows) {
          const id = brand<SessionId>(row.id);
          cursor = { updatedAt: row.sort_at, id };
          if (canRead && !canRead(id)) continue;
          const item = this.buildItemFromRow(
            id,
            row,
            childParents.has(id),
            knownWorkspaces,
            canRead,
          );
          if (!bucket.matches(item)) continue;
          if (items.length < limit) {
            items.push(item);
          } else {
            hasMore = true;
            break;
          }
        }

        for (const id of rowIds) {
          if (!preCached.has(id)) this.digests.evict(id);
        }

        if (hasMore || rows.length < batchSize) break;
      }

      if (hasMore) {
        const last = items[items.length - 1]!;
        const countWhere = [...whereParts, "(sort_at < ? OR (sort_at = ? AND id < ?))"];
        const countRows = await this.sqlite.read<{ readonly cnt: number }>(
          `SELECT COUNT(*) AS cnt FROM session_list_entries WHERE ${countWhere.join(" AND ")}`,
          ...baseParams,
          last.updatedAt,
          last.updatedAt,
          last.id,
        );
        remainingCount = countRows[0]?.cnt ?? 1;
      }

      const last = items[items.length - 1];
      return {
        items,
        ...(hasMore && last ? { nextCursor: { updatedAt: last.updatedAt, id: last.id } } : {}),
        hasMore,
        remainingCount,
      };
    }

    // Generic fallback for custom SessionListBucket variants.
    const batchSize = Math.max(limit * 2, 50);
    let hasMore = false;
    while (items.length <= limit) {
      const rows = cursor
        ? await this.sqlite.read<EntryRow>(
            `SELECT id, workspace_id, parent_id, sort_at FROM session_list_entries
             WHERE sort_at < ? OR (sort_at = ? AND id < ?)
             ORDER BY sort_at DESC, id DESC
             LIMIT ?`,
            cursor.updatedAt,
            cursor.updatedAt,
            cursor.id,
            batchSize,
          )
        : await this.sqlite.read<EntryRow>(
            `SELECT id, workspace_id, parent_id, sort_at FROM session_list_entries
             ORDER BY sort_at DESC, id DESC
             LIMIT ?`,
            batchSize,
          );
      if (rows.length === 0) break;

      const rowIds = rows.map((r) => brand<SessionId>(r.id));
      const preCached = new Set(rowIds.filter((id) => this.digests.digests.has(id)));
      await this.digests.loadMany(rowIds);
      const childParents = await this.findParentsWithChildren(rowIds);

      for (const row of rows) {
        const id = brand<SessionId>(row.id);
        cursor = { updatedAt: row.sort_at, id };
        if (canRead && !canRead(id)) continue;
        const item = this.buildItemFromRow(id, row, childParents.has(id), knownWorkspaces, canRead);
        if (item.parentId === undefined && excludeTopLevel.has(item.id)) continue;
        if (!bucket.matches(item)) continue;
        if (items.length < limit) {
          items.push(item);
        } else {
          hasMore = true;
          remainingCount++;
          break;
        }
      }

      for (const id of rowIds) {
        if (!preCached.has(id)) this.digests.evict(id);
      }
      if (hasMore || rows.length < batchSize) break;
    }

    const last = items[items.length - 1];
    return {
      items,
      ...(hasMore && last ? { nextCursor: { updatedAt: last.updatedAt, id: last.id } } : {}),
      hasMore,
      remainingCount,
    };
  }

  async resolveAncestors(id: SessionId): Promise<readonly SessionListItem[]> {
    const chain: SessionListItem[] = [];
    const visited = new Set<SessionId>();
    const knownWorkspaces = this.knownWorkspaceSet();
    let currentId: SessionId | undefined = id;

    while (currentId !== undefined && !visited.has(currentId)) {
      visited.add(currentId);
      const rows = await this.sqlite.read<EntryRow>(
        "SELECT id, workspace_id, parent_id, sort_at FROM session_list_entries WHERE id = ? LIMIT 1",
        currentId,
      );
      const row = rows[0];
      if (!row) break;
      await this.digests.load(currentId);
      const childParents = await this.findParentsWithChildren([currentId]);
      const item = this.buildItemFromRow(
        currentId,
        row,
        childParents.has(currentId),
        knownWorkspaces,
      );
      chain.unshift(item);
      currentId = item.parentId;
    }

    return chain;
  }

  private knownWorkspaceSet(): Set<WorkspaceId> {
    return new Set(this.workspaces?.items.map((w) => w.id) ?? []);
  }

  private markHot(id: SessionId): void {
    const idx = this.recentHotIds.indexOf(id);
    if (idx !== -1) this.recentHotIds.splice(idx, 1);
    this.recentHotIds.unshift(id);
    if (this.recentHotIds.length > MAX_RECENT_HOT_IDS) {
      this.recentHotIds.length = MAX_RECENT_HOT_IDS;
    }
  }

  private async loadEntries(ids: readonly SessionId[]): Promise<Map<SessionId, EntryRow>> {
    const map = new Map<SessionId, EntryRow>();
    if (ids.length === 0) return map;
    const placeholders = ids.map(() => "?").join(", ");
    const rows = await this.sqlite.read<EntryRow>(
      `SELECT id, workspace_id, parent_id, sort_at FROM session_list_entries WHERE id IN (${placeholders})`,
      ...ids,
    );
    for (const row of rows) {
      map.set(brand<SessionId>(row.id), row);
    }
    return map;
  }

  private async findParentsWithChildren(ids: readonly SessionId[]): Promise<Set<SessionId>> {
    const result = new Set<SessionId>();
    if (ids.length === 0) return result;
    const placeholders = ids.map(() => "?").join(", ");
    const rows = await this.sqlite.read<ParentRow>(
      `SELECT DISTINCT parent_id FROM session_list_entries WHERE parent_id IN (${placeholders})`,
      ...ids,
    );
    for (const row of rows) {
      result.add(brand<SessionId>(row.parent_id));
    }
    return result;
  }

  private buildItemFromRow(
    id: SessionId,
    row: EntryRow,
    hasChildren: boolean,
    knownWorkspaces: ReadonlySet<WorkspaceId>,
    canRead?: (id: SessionId) => boolean,
  ): SessionListItem {
    const digest = this.digests.digests.get(id);
    const rawWorkspaceId =
      (row.workspace_id !== null ? brand<WorkspaceId>(row.workspace_id) : undefined) ||
      digest?.get(sessionWorkspaceIdField) ||
      DEFAULT_WORKSPACE_ID;
    const workspaceId = knownWorkspaces.has(rawWorkspaceId) ? rawWorkspaceId : undefined;
    const rawParentId =
      row.parent_id !== null ? brand<SessionId>(row.parent_id) : digest?.get(sessionParentIdField);
    const parentId =
      rawParentId !== undefined && (!canRead || canRead(rawParentId)) ? rawParentId : undefined;
    const createdAt = digest?.get(sessionCreatedAtField) ?? 0;
    const updatedAt = row.sort_at || digest?.get(sessionUpdatedAtField) || createdAt;
    const title = digest?.get(sessionTitleField) ?? DEFAULT_TITLE;
    const pinnedAt = this.pins?.get(id);
    const status = (
      this.statuses?.active.items.get(id) ?? digest?.get(sessionStatusField)
    )?.present();

    return {
      id,
      ...(parentId !== undefined ? { parentId } : {}),
      ...(workspaceId !== undefined ? { workspaceId } : {}),
      title,
      updatedAt,
      ...(pinnedAt !== undefined ? { pinnedAt } : {}),
      ...(status !== undefined ? { status } : {}),
      hasChildren,
    };
  }
}
