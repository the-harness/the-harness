import { brand } from "@harness/brand";
import { inject, onServiceInit } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import type { SessionId } from "@harness/session-manager/types";
import { SqliteService } from "@harness/sqlite";
import { SyncedRecordHost } from "@harness/state-sync";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { onScopeDispose, shallowReactive, shallowReadonly, type ShallowReactive } from "reactivity";
import { sessionDraftsTable } from "./schema.ts";

interface Row {
  readonly session_id: string;
  readonly workspace_id: string | null;
}

export interface SessionDraftHooks {
  readonly mark: HookSlot<SessionId>;
  readonly undraft: HookSlot<SessionId>;
}

export class SessionDraftService {
  readonly hooks: SessionDraftHooks = {
    mark: new HookSlot(),
    undraft: new HookSlot(),
  };

  readonly host = new SyncedRecordHost<WorkspaceId | null>();
  readonly drafts: ShallowReactive<ReadonlyMap<SessionId, WorkspaceId | undefined>>;

  private readonly entries = shallowReactive(new Map<SessionId, WorkspaceId | undefined>());
  private readonly sqlite = inject(SqliteService);

  constructor() {
    this.drafts = shallowReadonly(this.entries) as ShallowReactive<
      ReadonlyMap<SessionId, WorkspaceId | undefined>
    >;

    onScopeDispose(() => {
      this.entries.clear();
      this.host.items.clear();
    });

    onServiceInit(async () => {
      await this.sqlite.ensureTable(sessionDraftsTable);
      const rows = await this.sqlite.read<Row>("SELECT session_id, workspace_id FROM session_drafts");
      for (const row of rows) {
        const id = brand<SessionId>(row.session_id);
        const ws = row.workspace_id !== null ? brand<WorkspaceId>(row.workspace_id) : undefined;
        this.entries.set(id, ws);
        this.host.items.set(id, ws ?? null);
      }
    });
  }

  isDraft(id: SessionId): boolean {
    return this.entries.has(id);
  }

  findByWorkspace(workspaceId: WorkspaceId): SessionId | undefined {
    for (const [id, ws] of this.entries) {
      if (ws === workspaceId) return id;
    }
    return undefined;
  }

  mark(id: SessionId, workspaceId?: WorkspaceId): void {
    const existing = this.entries.has(id);
    this.entries.set(id, workspaceId);
    this.host.items.set(id, workspaceId ?? null);
    this.sqlite.write(
      `INSERT INTO session_drafts (session_id, workspace_id) VALUES (?, ?)
       ON CONFLICT(session_id) DO UPDATE SET workspace_id = excluded.workspace_id`,
      id,
      workspaceId ?? null,
    );
    if (!existing) {
      this.hooks.mark.run(id);
    }
  }

  undraft(id: SessionId): void {
    if (!this.entries.has(id)) return;
    this.hooks.undraft.run(id, () => {
      this.entries.delete(id);
      this.host.items.delete(id);
      this.sqlite.write("DELETE FROM session_drafts WHERE session_id = ?", id);
    });
  }

  delete(id: SessionId): void {
    if (!this.entries.has(id)) return;
    this.entries.delete(id);
    this.host.items.delete(id);
    this.sqlite.write("DELETE FROM session_drafts WHERE session_id = ?", id);
  }
}
