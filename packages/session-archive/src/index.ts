import { inject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { SessionCatalog } from "@harness/session-catalog";
import { SqliteService, type SqliteMutation } from "@harness/sqlite";
import { StateSyncServerService, SyncedArrayHost, type ReadonlySyncedArrayHost } from "@harness/state-sync";
import {
  SessionArchiveRpcContract,
  SessionArchiveStateSyncContract,
  type ArchivedSession,
  type SessionSummary,
} from "./types.ts";

interface Row {
  readonly id: string;
  readonly workspace_id: string;
  readonly parent_id: string | null;
  readonly title: string | null;
  readonly created_at: number;
  readonly updated_at: number;
  readonly pinned_at: number | null;
  readonly archived_at: number | null;
  readonly model_id: string | null;
  readonly preset_id: string | null;
  readonly meta: string | null;
}

export class SessionArchiveService {
  readonly host: ReadonlySyncedArrayHost<ArchivedSession>;

  private readonly archived: ArchivedSession[];
  private readonly sqlite = inject(SqliteService);
  private readonly catalog = inject(SessionCatalog);

  get items(): readonly ArchivedSession[] {
    return this.archived;
  }

  constructor() {
    this.sqlite.createTable(
      "session_archive",
      "id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, parent_id TEXT, title TEXT, created_at INTEGER NOT NULL, " +
        "updated_at INTEGER NOT NULL, pinned_at INTEGER, archived_at INTEGER, model_id TEXT, preset_id TEXT, meta TEXT",
    );
    const rows = this.sqlite.read<Row>(
      "SELECT * FROM session_archive ORDER BY COALESCE(archived_at, updated_at) DESC",
    );
    const host = new SyncedArrayHost(rows.map(fromRow), {
      getId: (entry) => entry.summary.id,
    });
    this.host = host;
    this.archived = host.items;
  }

  archive(id: string): void {
    const root = this.catalog.get(id);
    if (!root) return;
    if (root.draft) {
      this.catalog.remove(id);
      return;
    }

    const subtree = this.collectCatalogSubtree(id);
    const at = Date.now();
    const entries: ArchivedSession[] = [];
    for (const item of subtree) {
      if (item.draft) continue;
      if (item.id === id) {
        const { pinnedAt: _, ...withoutPin } = item;
        entries.push({ summary: withoutPin, archivedAt: at });
      } else {
        entries.push({ summary: item });
      }
    }

    if (entries.length > 0) {
      this.sqlite.write(() => entries.map(insertMutation));
      for (const entry of entries) {
        insertSorted(this.archived, entry);
      }
    }
    this.catalog.remove(id);
  }

  unarchive(id: string): void {
    const root = this.archived.find((entry) => entry.summary.id === id);
    if (!root || root.archivedAt === undefined) return;
    if (this.hasArchivedAncestor(id)) return;

    const restorable = this.collectRestorableSubtree(id);
    if (restorable.length === 0) return;

    const ids = new Set(restorable.map((entry) => entry.summary.id));
    this.sqlite.write(() =>
      restorable.map((entry) => ["DELETE FROM session_archive WHERE id = ?", entry.summary.id] as const),
    );
    for (let i = this.archived.length - 1; i >= 0; i--) {
      if (ids.has(this.archived[i]!.summary.id)) this.archived.splice(i, 1);
    }

    this.catalog.restore(restorable.map((entry) => entry.summary));
  }

  remove(id: string): void {
    const ids = this.collectArchiveSubtreeIds(id);
    if (ids.length === 0) return;
    const idSet = new Set(ids);
    this.sqlite.write(() => ids.map((targetId) => ["DELETE FROM session_archive WHERE id = ?", targetId] as const));
    for (let i = this.archived.length - 1; i >= 0; i--) {
      if (idSet.has(this.archived[i]!.summary.id)) this.archived.splice(i, 1);
    }
  }

  private collectCatalogSubtree(rootId: string): SessionSummary[] {
    const result: SessionSummary[] = [];
    const queue = [rootId];
    const visited = new Set<string>();
    while (queue.length > 0) {
      const id = queue.shift()!;
      if (visited.has(id)) continue;
      visited.add(id);
      const item = this.catalog.get(id);
      if (!item) continue;
      result.push(item);
      for (const candidate of this.catalog.items) {
        if (candidate.parentId === id) queue.push(candidate.id);
      }
    }
    return result;
  }

  private hasArchivedAncestor(id: string): boolean {
    const visited = new Set<string>([id]);
    let parentId = this.archived.find((entry) => entry.summary.id === id)?.summary.parentId;
    while (parentId !== undefined && !visited.has(parentId)) {
      visited.add(parentId);
      const parent = this.archived.find((entry) => entry.summary.id === parentId);
      if (!parent) break;
      if (parent.archivedAt !== undefined) return true;
      parentId = parent.summary.parentId;
    }
    return false;
  }

  private collectRestorableSubtree(rootId: string): ArchivedSession[] {
    const result: ArchivedSession[] = [];
    const queue = [rootId];
    const visited = new Set<string>();
    while (queue.length > 0) {
      const id = queue.shift()!;
      if (visited.has(id)) continue;
      visited.add(id);
      const entry = this.archived.find((item) => item.summary.id === id);
      if (!entry) continue;
      if (id !== rootId && entry.archivedAt !== undefined) continue;
      result.push(entry);
      for (const child of this.archived) {
        if (child.summary.parentId === id) queue.push(child.summary.id);
      }
    }
    return result;
  }

  private collectArchiveSubtreeIds(rootId: string): string[] {
    const result: string[] = [];
    const queue = [rootId];
    const visited = new Set<string>();
    while (queue.length > 0) {
      const id = queue.shift()!;
      if (visited.has(id)) continue;
      visited.add(id);
      if (!this.archived.some((entry) => entry.summary.id === id)) continue;
      result.push(id);
      for (const child of this.archived) {
        if (child.summary.parentId === id) queue.push(child.summary.id);
      }
    }
    return result;
  }
}

export function useSessionArchiveHandlers(): void {
  const service = inject(SessionArchiveService);
  const { archive, unarchive, remove } = SessionArchiveRpcContract.endpoints;
  inject(StateSyncServerService).useHandlers(SessionArchiveStateSyncContract, {
    items: () => service.host,
  });
  inject(RpcServerService).useHandlers(SessionArchiveRpcContract, {
    archive: (input) => service.archive(archive.input.parse(input).id),
    unarchive: (input) => service.unarchive(unarchive.input.parse(input).id),
    remove: (input) => service.remove(remove.input.parse(input).id),
  });
}

function insertSorted(items: ArchivedSession[], entry: ArchivedSession): void {
  const key = entry.archivedAt ?? entry.summary.updatedAt;
  const target = items.findIndex((item) => (item.archivedAt ?? item.summary.updatedAt) <= key);
  if (target === -1) items.push(entry);
  else items.splice(target, 0, entry);
}

function insertMutation({ summary, archivedAt }: ArchivedSession): SqliteMutation {
  return [
    "INSERT OR REPLACE INTO session_archive (id, workspace_id, parent_id, title, created_at, updated_at, pinned_at, archived_at, model_id, preset_id, meta) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    summary.id,
    summary.workspaceId,
    summary.parentId ?? null,
    summary.title ?? null,
    summary.createdAt,
    summary.updatedAt,
    summary.pinnedAt ?? null,
    archivedAt ?? null,
    summary.modelId ?? null,
    summary.presetId ?? null,
    summary.meta === undefined ? null : JSON.stringify(summary.meta),
  ];
}

function fromRow(row: Row): ArchivedSession {
  return {
    summary: {
      id: row.id,
      workspaceId: row.workspace_id,
      parentId: row.parent_id ?? undefined,
      title: row.title ?? undefined,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      pinnedAt: row.pinned_at ?? undefined,
      modelId: row.model_id ?? undefined,
      presetId: row.preset_id ?? undefined,
      meta: row.meta ? (JSON.parse(row.meta) as Record<string, unknown>) : undefined,
    },
    archivedAt: row.archived_at ?? undefined,
  };
}
