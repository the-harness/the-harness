import { inject } from "@harness/di";
import { SqliteService, type SqliteMutation } from "@harness/sqlite";
import { SyncedArrayHost, type ReadonlySyncedArrayHost } from "@harness/state-sync";
import { serializeValue } from "@harness/variants";
import { onScopeDispose } from "reactivity";
import type { SessionSummary } from "./types.ts";

export * from "./types.ts";

interface Row {
  readonly id: string;
  readonly workspace_id: string;
  readonly parent_id: string | null;
  readonly title: string | null;
  readonly created_at: number;
  readonly updated_at: number;
  readonly pinned_at: number | null;
  readonly model_id: string | null;
  readonly preset_id: string | null;
  readonly meta: string | null;
}

export interface CreateSessionInput {
  readonly id?: string;
  readonly workspaceId: string;
  readonly parentId?: string;
  readonly modelId?: string;
  readonly presetId?: string;
  readonly meta?: Record<string, unknown>;
  readonly draft?: boolean;
}

export class SessionCatalog {
  readonly host: ReadonlySyncedArrayHost<SessionSummary>;

  private readonly summaries: SessionSummary[];
  private readonly sqlite = inject(SqliteService);
  private readonly createListeners = new Set<(id: string) => void>();
  private readonly removeListeners = new Set<(id: string) => void>();

  get items(): readonly SessionSummary[] {
    return this.summaries;
  }

  constructor() {
    this.sqlite.createTable(
      "session_catalog",
      "id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, parent_id TEXT, title TEXT, created_at INTEGER NOT NULL, " +
        "updated_at INTEGER NOT NULL, pinned_at INTEGER, model_id TEXT, preset_id TEXT, meta TEXT",
    );
    const rows = this.sqlite.read<Row>(
      "SELECT * FROM session_catalog ORDER BY updated_at DESC",
    );
    const host = new SyncedArrayHost(rows.length > 0 ? rows.map(fromRow) : this.importLegacy());
    this.host = host;
    this.summaries = host.items;
    onScopeDispose(() => {
      this.createListeners.clear();
      this.removeListeners.clear();
    });
  }

  get(id: string): SessionSummary | undefined {
    return this.items.find((item) => item.id === id);
  }

  create(input: CreateSessionInput): SessionSummary {
    const id = input.id ?? crypto.randomUUID();
    const existing = this.get(id);
    if (existing) return existing;
    const now = Date.now();
    let summary: SessionSummary = {
      id,
      workspaceId: input.workspaceId,
      parentId: input.parentId,
      createdAt: now,
      updatedAt: now,
      modelId: input.modelId,
      presetId: input.presetId,
      draft: input.draft ? (true as const) : undefined,
    };
    const serializeMeta = () => {
      if (input.meta !== undefined) {
        summary = { ...summary, meta: serializeValue(input.meta) as SessionSummary["meta"] };
      }
      return summary;
    };
    // Serializing inside the write lets a failure reject the whole batch.
    if (summary.draft) serializeMeta();
    else this.sqlite.write(() => [this.insertMutation(serializeMeta())]);
    this.summaries.unshift(summary);
    for (const listener of [...this.createListeners]) listener(id);
    return summary;
  }

  // Persists a draft with its current fields; no-op for persisted sessions.
  commit(id: string): void {
    const index = this.items.findIndex((item) => item.id === id);
    if (index === -1) return;
    const { draft, ...next } = this.items[index]!;
    if (!draft) return;
    this.summaries[index] = next;
    this.sqlite.write(() => [this.insertMutation(next)]);
  }

  // Restores previously exported summaries into the active catalog.
  restore(summaries: readonly SessionSummary[]): void {
    const missing = summaries.filter((item) => !this.get(item.id));
    if (missing.length === 0) return;
    const fresh: SessionSummary[] = [];
    this.sqlite.write(() => missing.map(({ meta, ...fields }) => {
      const encodedMeta = meta === undefined ? null : JSON.stringify(meta);
      const restored: SessionSummary = encodedMeta === null
        ? fields
        : { ...fields, meta: JSON.parse(encodedMeta) };
      fresh.push(restored);
      return this.insertMutation(restored, encodedMeta);
    }));
    for (const item of fresh) {
      const target = this.summaries.findIndex((entry) => entry.updatedAt <= item.updatedAt);
      if (target === -1) this.summaries.push(item);
      else this.summaries.splice(target, 0, item);
    }
    for (const item of fresh) {
      for (const listener of [...this.createListeners]) listener(item.id);
    }
  }

  rename(id: string, title: string): void {
    const trimmed = title.trim();
    if (trimmed) this.update(id, { title: trimmed });
  }

  // Only the given fields change; passing null clears modelId.
  configure(id: string, config: { readonly modelId?: string | null; readonly presetId?: string }): void {
    const current = this.get(id);
    if (!current) return;
    this.update(id, {
      modelId: config.modelId === null ? undefined : (config.modelId ?? current.modelId),
      presetId: config.presetId ?? current.presetId,
    });
  }

  setMeta(id: string, meta: Record<string, unknown> | undefined): void {
    this.update(id, {
      meta: meta && Object.keys(meta).length > 0
        ? serializeValue(meta) as SessionSummary["meta"]
        : undefined,
    });
  }

  touch(id: string): void {
    const index = this.items.findIndex((item) => item.id === id);
    if (index === -1) return;
    const current = this.items[index]!;
    const at = Date.now();
    if (current.updatedAt === at) return;
    const next: SessionSummary = { ...current, updatedAt: at };
    this.summaries.splice(index, 1);
    const target = this.summaries.findIndex((item) => item.updatedAt <= at);
    if (target === -1) this.summaries.push(next);
    else this.summaries.splice(target, 0, next);
    if (current.draft) return;
    this.sqlite.write(() => [["UPDATE session_catalog SET updated_at = ? WHERE id = ?", at, id]]);
  }

  pin(id: string): void {
    const index = this.items.findIndex((item) => item.id === id);
    if (index === -1) return;
    const current = this.items[index]!;
    if (current.pinnedAt !== undefined) return;
    const at = Date.now();
    this.summaries[index] = { ...current, pinnedAt: at };
    if (current.draft) return;
    this.sqlite.write(() => [["UPDATE session_catalog SET pinned_at = ? WHERE id = ?", at, id]]);
  }

  unpin(id: string): void {
    const index = this.items.findIndex((item) => item.id === id);
    if (index === -1) return;
    const current = this.items[index]!;
    if (current.pinnedAt === undefined) return;
    const { pinnedAt: _, ...rest } = current;
    this.summaries[index] = rest;
    if (current.draft) return;
    this.sqlite.write(() => [["UPDATE session_catalog SET pinned_at = NULL WHERE id = ?", id]]);
  }

  // Child sessions go with their parent.
  remove(id: string): void {
    for (const child of this.items.filter((item) => item.parentId === id)) this.remove(child.id);
    const index = this.items.findIndex((item) => item.id === id);
    if (index === -1) return;
    const [removed] = this.summaries.splice(index, 1);
    if (!removed!.draft) this.sqlite.write(() => [["DELETE FROM session_catalog WHERE id = ?", id]]);
    for (const listener of [...this.removeListeners]) listener(id);
  }

  onCreate(listener: (id: string) => void): () => void {
    this.createListeners.add(listener);
    return () => this.createListeners.delete(listener);
  }

  onRemove(listener: (id: string) => void): () => void {
    this.removeListeners.add(listener);
    return () => this.removeListeners.delete(listener);
  }

  private update(
    id: string,
    patch: Partial<Pick<SessionSummary, "title" | "modelId" | "presetId" | "meta">>,
  ): void {
    const index = this.items.findIndex((item) => item.id === id);
    if (index === -1) return;
    const current = this.items[index]!;
    const next = { ...current, ...patch };
    if (JSON.stringify(next) === JSON.stringify(current)) return;
    this.summaries[index] = next;
    if (next.draft) return;
    this.sqlite.write(() => [
      [
        "UPDATE session_catalog SET title = ?, model_id = ?, preset_id = ?, meta = ? WHERE id = ?",
        next.title ?? null,
        next.modelId ?? null,
        next.presetId ?? null,
        next.meta === undefined ? null : JSON.stringify(next.meta),
        id,
      ],
    ]);
  }

  private insertMutation(
    summary: SessionSummary,
    meta = summary.meta === undefined ? null : JSON.stringify(summary.meta),
  ): SqliteMutation {
    return [
        "INSERT INTO session_catalog (id, workspace_id, parent_id, title, created_at, updated_at, pinned_at, model_id, preset_id, meta) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        summary.id,
        summary.workspaceId,
        summary.parentId ?? null,
        summary.title ?? null,
        summary.createdAt,
        summary.updatedAt,
        summary.pinnedAt ?? null,
        summary.modelId ?? null,
        summary.presetId ?? null,
        meta,
    ];
  }

  // The previous `sessions` table stored display strings and rewrote every row on each change.
  private importLegacy(): SessionSummary[] {
    const exists = this.sqlite.read(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sessions'",
    );
    if (exists.length === 0) return [];
    const now = Date.now();
    const legacy = this.sqlite.read<{
      id: string;
      workspace_id: string;
      title: string;
      meta: string | null;
    }>("SELECT id, workspace_id, title, meta FROM sessions ORDER BY position ASC");
    const items = legacy.map((row, index) =>
      fromRow({
        id: row.id,
        workspace_id: row.workspace_id,
        parent_id: null,
        title: row.title === "New conversation" ? null : row.title,
        created_at: now - index,
        updated_at: now - index,
        pinned_at: null,
        model_id: null,
        preset_id: null,
        meta: row.meta,
      }),
    );
    this.sqlite.write(() => [
      ...items.map(
        (item) =>
          [
            "INSERT INTO session_catalog (id, workspace_id, title, created_at, updated_at, meta) VALUES (?, ?, ?, ?, ?, ?)",
            item.id,
            item.workspaceId,
            item.title ?? null,
            item.createdAt,
            item.updatedAt,
            item.meta ? JSON.stringify(item.meta) : null,
          ] as const,
      ),
      ["DROP TABLE sessions"],
    ]);
    return items;
  }
}

function fromRow(row: Row): SessionSummary {
  return {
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
  };
}
