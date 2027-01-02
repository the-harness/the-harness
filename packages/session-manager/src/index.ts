import { brand } from "@harness/brand";
import { inject, onServiceInit } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import { SqliteService } from "@harness/sqlite";
import { onScopeDispose } from "reactivity";
import { sessionsTable } from "./schema.ts";
import type { SessionId } from "./types.ts";

export * from "./types.ts";

const MAX_KNOWN_CACHE = 4096;

interface Row {
  readonly id: string;
}

export interface SessionManagerHooks {
  readonly create: HookSlot<SessionId, Promise<void> | void>;
  readonly remove: HookSlot<SessionId>;
}

export class SessionManager {
  readonly hooks: SessionManagerHooks = {
    create: new HookSlot(),
    remove: new HookSlot(),
  };

  private readonly sqlite = inject(SqliteService);
  private readonly known = new Set<SessionId>();

  constructor() {
    onScopeDispose(() => {
      this.known.clear();
    });

    onServiceInit(async () => {
      await this.sqlite.ensureTable(sessionsTable);
    });
  }

  async exists(id: SessionId): Promise<boolean> {
    if (this.known.has(id)) return true;
    const rows = await this.sqlite.read<Row>("SELECT id FROM sessions WHERE id = ? LIMIT 1", id);
    if (rows.length > 0) {
      this.remember(id);
      return true;
    }
    return false;
  }

  async create(id: SessionId = brand<SessionId>(crypto.randomUUID())): Promise<SessionId> {
    if (await this.exists(id)) return id;
    this.sqlite.write("INSERT OR IGNORE INTO sessions (id) VALUES (?)", id);
    this.remember(id);

    try {
      await this.hooks.create.run(id, () => undefined);
    } catch (error) {
      this.remove(id);
      throw error;
    }
    return id;
  }

  remove(id: SessionId): void {
    this.known.delete(id);
    this.sqlite.write("DELETE FROM sessions WHERE id = ?", id);
    this.hooks.remove.run(id);
  }

  private remember(id: SessionId): void {
    if (this.known.size >= MAX_KNOWN_CACHE) {
      const oldest = this.known.values().next().value;
      if (oldest !== undefined) this.known.delete(oldest);
    }
    this.known.add(id);
  }
}
