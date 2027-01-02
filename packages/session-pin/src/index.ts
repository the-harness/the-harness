import { brand } from "@harness/brand";
import { inject, onServiceInit } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import type { SessionId } from "@harness/session-manager/types";
import { SqliteService } from "@harness/sqlite";
import { SyncedRecordHost } from "@harness/state-sync";
import { onScopeDispose, shallowReactive, shallowReadonly, type ShallowReactive } from "reactivity";
import { sessionPinsTable } from "./schema.ts";

interface Row {
  readonly session_id: string;
  readonly pinned_at: number;
}

export interface SessionPinHooks {
  readonly change: HookSlot<SessionId>;
}

export class SessionPinService {
  readonly hooks: SessionPinHooks = {
    change: new HookSlot(),
  };

  readonly host = new SyncedRecordHost<number>();
  readonly pinned: ShallowReactive<ReadonlyMap<SessionId, number>>;

  private readonly sqlite = inject(SqliteService);
  private readonly entries = shallowReactive(new Map<SessionId, number>());

  constructor() {
    this.pinned = shallowReadonly(this.entries) as ShallowReactive<ReadonlyMap<SessionId, number>>;

    onScopeDispose(() => {
      this.entries.clear();
      this.host.items.clear();
    });

    onServiceInit(async () => {
      await this.sqlite.ensureTable(sessionPinsTable);
      const rows = await this.sqlite.read<Row>(
        "SELECT session_id, pinned_at FROM session_pins ORDER BY pinned_at DESC, session_id DESC",
      );
      for (const row of rows) {
        const id = brand<SessionId>(row.session_id);
        this.entries.set(id, row.pinned_at);
        this.host.items.set(id, row.pinned_at);
      }
    });
  }

  get(id: SessionId): number | undefined {
    return this.entries.get(id);
  }

  isPinned(id: SessionId): boolean {
    return this.entries.has(id);
  }

  pin(id: SessionId): void {
    if (this.entries.has(id)) return;
    const at = Date.now();
    this.entries.set(id, at);
    this.host.items.set(id, at);
    this.sqlite.write(
      `INSERT INTO session_pins (session_id, pinned_at) VALUES (?, ?)
       ON CONFLICT(session_id) DO UPDATE SET pinned_at = excluded.pinned_at`,
      id,
      at,
    );
    this.hooks.change.run(id);
  }

  unpin(id: SessionId): void {
    if (!this.entries.has(id)) return;
    this.entries.delete(id);
    this.host.items.delete(id);
    this.sqlite.write("DELETE FROM session_pins WHERE session_id = ?", id);
    this.hooks.change.run(id);
  }
}
