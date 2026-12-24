import { brand } from "@harness/brand";
import { CurrentScope, inject, onServiceInit, type Scope } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import { SqliteService } from "@harness/sqlite";
import { SyncedArrayHost, watchPublish } from "@harness/state-sync";
import { onScopeDispose, shallowReactive, type ShallowReactive } from "reactivity";
import { sessionCatalogTable } from "./schema.ts";
import type { ArchivedSessionRecord, SessionId, SessionInfo } from "./types.ts";

export * from "./types.ts";

interface Row {
  readonly id: string;
  readonly parent_id: string | null;
  readonly archived: number;
  readonly archived_at: number | null;
  readonly draft: number;
}

export interface CreateSessionInput {
  readonly id?: SessionId;
  readonly parentId?: SessionId;
  readonly draft?: boolean;
}

export interface Session extends SessionInfo {
  readonly scope: Scope;
}

export interface SessionSetupInput {
  readonly id: SessionId;
  readonly scope: Scope;
}

export interface SessionManagerHooks {
  readonly setup: HookSlot<SessionSetupInput>;
  readonly remove: HookSlot<SessionId>;
  readonly undraft: HookSlot<SessionId>;
  readonly archive: HookSlot<SessionId>;
  readonly unarchive: HookSlot<SessionId>;
}

export class SessionManager {
  readonly hooks: SessionManagerHooks = {
    setup: new HookSlot(),
    remove: new HookSlot(),
    undraft: new HookSlot(),
    archive: new HookSlot(),
    unarchive: new HookSlot(),
  };

  private readonly entries = shallowReactive(new Map<SessionId, Session>());
  private readonly parentIds = shallowReactive(new Map<SessionId, SessionId>());
  private readonly sqlite = inject(SqliteService);
  private readonly currentScope = inject(CurrentScope);
  private archiveQueue: Promise<unknown> = Promise.resolve();
  readonly host: SyncedArrayHost<SessionInfo>;

  get sessions(): ShallowReactive<ReadonlyMap<SessionId, Session>> {
    return this.entries;
  }

  constructor() {
    const project = (): SessionInfo[] =>
      [...this.sessions.values()].map(({ id, parentId, draft }) => ({
        id,
        ...(parentId !== undefined ? { parentId } : {}),
        ...(draft !== undefined ? { draft } : {}),
      }));
    this.host = new SyncedArrayHost<SessionInfo>(project());
    watchPublish(
      () => {
        for (const session of this.sessions.values()) {
          session.draft;
        }
      },
      () => {
        this.host.items.splice(0, this.host.items.length, ...project());
      },
    );

    onScopeDispose(() => {
      for (const session of this.entries.values()) session.scope.dispose();
      this.entries.clear();
      this.parentIds.clear();
    });

    onServiceInit(async () => {
      await this.sqlite.ensureTable(sessionCatalogTable);
      const rows = await this.sqlite.read<Row>("SELECT * FROM session_catalog");
      for (const row of rows) {
        if (row.parent_id !== null) {
          this.parentIds.set(brand<SessionId>(row.id), brand<SessionId>(row.parent_id));
        }
        if (row.archived === 0) {
          this.mountSession(fromRow(row));
        }
      }
    });
  }

  parentOf(id: SessionId): SessionId | undefined {
    return this.entries.get(id)?.parentId ?? this.parentIds.get(id);
  }

  loadArchived(): Promise<readonly ArchivedSessionRecord[]> {
    return this.runArchiveTask(async () => {
      const rows = await this.sqlite.read<Row>(
        "SELECT id, parent_id, archived_at FROM session_catalog WHERE archived = 1 ORDER BY archived_at DESC",
      );
      return rows.map(toArchivedRecord);
    });
  }

  async create(input: CreateSessionInput = {}): Promise<SessionId> {
    const id = input.id ?? brand<SessionId>(crypto.randomUUID());
    if (this.entries.has(id)) return id;

    const info: SessionInfo = {
      id,
      parentId: input.parentId,
      draft: input.draft ? (true as const) : undefined,
    };
    this.insertSession(info);

    try {
      const scope = this.mountSession(info);
      await scope.ready().catch((error: unknown) => {
        if (!scope.isDisposed) throw error;
      });
    } catch (error) {
      if (this.entries.has(id)) {
        await this.remove(id);
      } else {
        this.sqlite.write("DELETE FROM session_catalog WHERE id = ?", id);
        this.hooks.remove.run(id);
      }
      throw error;
    }
    return id;
  }

  undraft(id: SessionId): void {
    const session = this.entries.get(id);
    if (!session || !session.draft) return;
    this.hooks.undraft.run(id, () => {
      const { draft: _, ...next } = session;
      this.entries.set(id, next);
      this.sqlite.write("UPDATE session_catalog SET draft = 0 WHERE id = ?", id);
    });
  }

  archive(id: SessionId): void {
    const root = this.entries.get(id);
    if (!root) return;
    if (root.draft) {
      this.removeActiveSubtree(id);
      return;
    }

    const subtree = this.collectActiveSubtree(id);
    const at = Date.now();
    const records: ArchivedSessionRecord[] = [];
    for (const item of subtree) {
      if (item.draft) {
        this.removeActiveSubtree(item.id);
        continue;
      }
      records.push(
        item.id === id
          ? { id: item.id, parentId: item.parentId, archivedAt: at }
          : { id: item.id, parentId: item.parentId },
      );
    }

    for (const record of records) {
      this.sqlite.write(
        "UPDATE session_catalog SET archived = 1, archived_at = ? WHERE id = ?",
        record.archivedAt ?? null,
        record.id,
      );
      const session = this.entries.get(record.id);
      session?.scope.dispose();
      this.entries.delete(record.id);
      this.hooks.archive.run(record.id);
    }
  }

  unarchive(id: SessionId): Promise<void> {
    return this.runArchiveTask(async () => {
      const root = await this.readArchivedRow(id);
      if (!root || root.archivedAt === undefined) return;
      if (await this.hasArchivedAncestor(root.parentId, id)) return;

      const restorable = await this.collectArchivedSubtree(root, true);
      for (const entry of restorable) {
        this.sqlite.write(
          "UPDATE session_catalog SET archived = 0, archived_at = NULL WHERE id = ?",
          entry.id,
        );
        this.mountSession({ id: entry.id, parentId: entry.parentId });
        this.hooks.unarchive.run(entry.id);
      }
    });
  }

  remove(id: SessionId): Promise<void> {
    this.removeActiveSubtree(id);
    return this.runArchiveTask(async () => {
      const root = await this.readArchivedRow(id);
      if (!root) return;
      const targets = await this.collectArchivedSubtree(root, false);
      for (const target of targets) {
        this.parentIds.delete(target.id);
        this.sqlite.write("DELETE FROM session_catalog WHERE id = ?", target.id);
        this.hooks.remove.run(target.id);
      }
    });
  }

  private runArchiveTask<T>(task: () => Promise<T>): Promise<T> {
    const next = this.archiveQueue.then(
      async () => {
        await this.sqlite.flush();
        return task();
      },
      async () => {
        await this.sqlite.flush();
        return task();
      },
    );
    this.archiveQueue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  private async readArchivedRow(id: SessionId): Promise<ArchivedSessionRecord | undefined> {
    const rows = await this.sqlite.read<Row>(
      "SELECT id, parent_id, archived_at FROM session_catalog WHERE id = ? AND archived = 1",
      id,
    );
    return rows[0] ? toArchivedRecord(rows[0]) : undefined;
  }

  private async hasArchivedAncestor(
    initialParentId: SessionId | undefined,
    rootId: SessionId,
  ): Promise<boolean> {
    const visited = new Set<SessionId>([rootId]);
    let parentId = initialParentId;
    while (parentId !== undefined && !visited.has(parentId)) {
      visited.add(parentId);
      const parent = await this.readArchivedRow(parentId);
      if (!parent) break;
      if (parent.archivedAt !== undefined) return true;
      parentId = parent.parentId;
    }
    return false;
  }

  private async collectArchivedSubtree(
    root: ArchivedSessionRecord,
    stopAtExplicitArchive: boolean,
  ): Promise<ArchivedSessionRecord[]> {
    const result: ArchivedSessionRecord[] = [root];
    const queue: SessionId[] = [root.id];
    const visited = new Set<SessionId>([root.id]);
    while (queue.length > 0) {
      const id = queue.shift()!;
      const rows = await this.sqlite.read<Row>(
        "SELECT id, parent_id, archived_at FROM session_catalog WHERE parent_id = ? AND archived = 1",
        id,
      );
      for (const row of rows) {
        const rowId = brand<SessionId>(row.id);
        if (visited.has(rowId)) continue;
        if (stopAtExplicitArchive && row.archived_at !== null) continue;
        visited.add(rowId);
        result.push(toArchivedRecord(row));
        queue.push(rowId);
      }
    }
    return result;
  }

  private removeActiveSubtree(id: SessionId): void {
    for (const active of this.collectActiveSubtree(id).reverse()) {
      active.scope.dispose();
      this.entries.delete(active.id);
      this.parentIds.delete(active.id);
      this.sqlite.write("DELETE FROM session_catalog WHERE id = ?", active.id);
      this.hooks.remove.run(active.id);
    }
  }

  private mountSession(info: SessionInfo): Scope {
    const existing = this.entries.get(info.id);
    if (existing) return existing.scope;
    const scope = this.currentScope.createChild({ id: `session:${info.id}` });
    this.entries.set(info.id, { ...info, scope });
    try {
      scope.setup(() => this.hooks.setup.run({ id: info.id, scope }));
      return scope;
    } catch (error) {
      scope.dispose();
      this.entries.delete(info.id);
      throw error;
    }
  }

  private insertSession(info: SessionInfo): void {
    if (info.parentId !== undefined) {
      this.parentIds.set(info.id, info.parentId);
    }
    this.sqlite.write(
      "INSERT INTO session_catalog (id, parent_id, archived, archived_at, draft) VALUES (?, ?, 0, NULL, ?)",
      info.id,
      info.parentId ?? null,
      info.draft ? 1 : 0,
    );
  }

  private collectActiveSubtree(rootId: SessionId): Session[] {
    const result: Session[] = [];
    const queue = [rootId];
    const visited = new Set<SessionId>();
    while (queue.length > 0) {
      const id = queue.shift()!;
      if (visited.has(id)) continue;
      visited.add(id);
      const item = this.entries.get(id);
      if (!item) continue;
      result.push(item);
      for (const candidate of this.entries.values()) {
        if (candidate.parentId === id) queue.push(candidate.id);
      }
    }
    return result;
  }
}

function toArchivedRecord(row: Row): ArchivedSessionRecord {
  return {
    id: brand<SessionId>(row.id),
    parentId: row.parent_id !== null ? brand<SessionId>(row.parent_id) : undefined,
    archivedAt: row.archived_at ?? undefined,
  };
}

function fromRow(row: Row): SessionInfo {
  return {
    id: brand<SessionId>(row.id),
    parentId: row.parent_id !== null ? brand<SessionId>(row.parent_id) : undefined,
    draft: row.draft ? (true as const) : undefined,
  };
}
