import { brand } from "@harness/brand";
import { CurrentScope, inject, onServiceInit, optionalInject } from "@harness/di";
import type { SessionId } from "@harness/session-manager/types";
import { SqliteService } from "@harness/sqlite";
import type { z } from "zod";
import { sessionStorageTable } from "./schema.ts";

export interface SessionStorageEntry<T> {
  get(): Promise<T | undefined>;
  set(value: T): void;
  delete(): void;
}

export interface SessionStorageHostEntry<T> {
  get(sessionId: SessionId): Promise<T | undefined>;
  set(sessionId: SessionId, value: T): void;
  delete(sessionId: SessionId): void;
}

interface SessionStorageRow {
  readonly value: string;
}

export class SessionStorageHost {
  private readonly sqlite = inject(SqliteService);

  constructor() {
    onServiceInit(async () => {
      await this.sqlite.ensureTable(sessionStorageTable);
    });
  }

  use<T>(key: string, schema: z.ZodType<T>): SessionStorageHostEntry<T> {
    return {
      get: async (sessionId) => {
        const rows = await this.sqlite.read<SessionStorageRow>(
          "SELECT value FROM session_storage WHERE session_id = ? AND key = ?",
          sessionId,
          key,
        );
        const raw = rows[0]?.value;
        if (raw === undefined) return undefined;
        return schema.parse(JSON.parse(raw));
      },
      set: (sessionId, value) => {
        this.sqlite.write(
          `INSERT INTO session_storage (session_id, key, value) VALUES (?, ?, ?)
           ON CONFLICT(session_id, key) DO UPDATE SET value = excluded.value`,
          sessionId,
          key,
          JSON.stringify(value),
        );
      },
      delete: (sessionId) => {
        this.sqlite.write(
          "DELETE FROM session_storage WHERE session_id = ? AND key = ?",
          sessionId,
          key,
        );
      },
    };
  }

  remove(sessionId: SessionId): void {
    this.sqlite.write("DELETE FROM session_storage WHERE session_id = ?", sessionId);
  }
}

export interface SessionStorageServiceOptions {
  readonly id?: string;
}

export class SessionStorageService {
  readonly sessionId: SessionId;
  private readonly host = inject(SessionStorageHost);

  constructor(options: SessionStorageServiceOptions = {}) {
    const scopeId = optionalInject(CurrentScope)?.id;
    const raw = options.id ?? scopeId;
    if (!raw) throw new Error("SessionStorageService requires a session id");
    this.sessionId = brand<SessionId>(raw.startsWith("session:") ? raw.slice(8) : raw);
  }

  use<T>(key: string, schema: z.ZodType<T>): SessionStorageEntry<T> {
    const entry = this.host.use(key, schema);
    return {
      get: () => entry.get(this.sessionId),
      set: (value) => entry.set(this.sessionId, value),
      delete: () => entry.delete(this.sessionId),
    };
  }
}
