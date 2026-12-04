import { inject } from "@harness/di";
import { SqliteService } from "@harness/sqlite";
import { StateSyncServerService, SyncedRecordHost } from "@harness/state-sync";
import { computed, onScopeDispose, shallowReactive, type ComputedRef } from "reactivity";
import {
  InteractionRequest,
  InteractionStateSyncContract,
  type InteractionEntry,
  type InteractionResult,
} from "./variants.ts";

export * from "./variants.ts";

interface Deferred<T> {
  resolve: (value: InteractionResult<T>) => void;
}

export class InteractionHostService {
  private readonly sqlite = inject(SqliteService);
  readonly active = new SyncedRecordHost<readonly InteractionEntry[]>();

  private readonly pendingById = new Map<string, InteractionEntry>();
  private readonly deferredById = new Map<string, Deferred<any>>();

  constructor() {
    this.sqlite.createTable(
      "session_interactions",
      `id TEXT PRIMARY KEY,
       session_id TEXT NOT NULL,
       data_json TEXT NOT NULL,
       status TEXT NOT NULL,
       result_json TEXT,
       created_at INTEGER NOT NULL`,
    );
  }

  register(entry: InteractionEntry, deferred?: Deferred<any>): void {
    this.pendingById.set(entry.id, entry);
    if (deferred) this.deferredById.set(entry.id, deferred);

    this.sqlite.write(() => [
      [
        `INSERT OR REPLACE INTO session_interactions (id, session_id, data_json, status, created_at)
         VALUES (?, ?, ?, 'pending', ?)`,
        entry.id,
        entry.sessionId,
        JSON.stringify(InteractionRequest.serialize(entry.request)),
        entry.createdAt,
      ],
    ]);

    this.syncSession(entry.sessionId);
  }

  resolve(id: string, result: InteractionResult): boolean {
    const entry = this.pendingById.get(id);
    if (!entry || (result.status === "resolved" && !entry.request.validateResponse(result.data))) {
      return false;
    }

    this.sqlite.write(() => [
      [
        `UPDATE session_interactions SET status = ?, result_json = ? WHERE id = ? AND status = 'pending'`,
        result.status,
        JSON.stringify(result),
        id,
      ],
    ]);

    this.pendingById.delete(id);
    const deferred = this.deferredById.get(id);
    this.deferredById.delete(id);
    this.syncSession(entry.sessionId);
    deferred?.resolve(result);
    return true;
  }

  recoverFromSqlite(): void {
    const rows = this.sqlite.read<{
      id: string;
      session_id: string;
      data_json: string;
      created_at: number;
    }>(
      `SELECT id, session_id, data_json, created_at FROM session_interactions WHERE status = 'pending' ORDER BY created_at ASC`,
    );

    const sessions = new Set<string>();
    for (const row of rows) {
      let request: InteractionRequest;
      try {
        request = InteractionRequest.deserialize(JSON.parse(row.data_json));
      } catch {
        continue;
      }
      this.pendingById.set(row.id, {
        id: row.id,
        sessionId: row.session_id,
        request,
        createdAt: row.created_at,
      });
      sessions.add(row.session_id);
    }
    for (const sessionId of sessions) {
      this.syncSession(sessionId);
    }
  }

  private syncSession(sessionId: string): void {
    const list: InteractionEntry[] = [];
    for (const entry of this.pendingById.values()) {
      if (entry.sessionId === sessionId) list.push(entry);
    }
    if (list.length > 0) {
      this.active.items.set(sessionId, list);
    } else {
      this.active.items.delete(sessionId);
    }
  }
}

export class SessionInteractionService {
  private readonly host = inject(InteractionHostService);
  private readonly localPending = shallowReactive(new Map<string, InteractionEntry>());

  readonly pending: ComputedRef<readonly InteractionEntry[]> = computed(() => [
    ...this.localPending.values(),
  ]);

  private readonly sessionId: string;

  constructor(sessionId: string) {
    this.sessionId = sessionId;
    onScopeDispose(() => {
      for (const id of this.localPending.keys()) {
        this.host.resolve(id, { status: "cancelled", reason: "Session disposed" });
      }
      this.localPending.clear();
    });
  }

  request<TRes = unknown>(
    req: InteractionRequest,
    options?: { signal?: AbortSignal; steerSignal?: AbortSignal },
  ): Promise<InteractionResult<TRes>> {
    const id = `${this.sessionId}:${crypto.randomUUID()}`;
    const entry: InteractionEntry = {
      id,
      sessionId: this.sessionId,
      request: req,
      createdAt: Date.now(),
    };

    return new Promise<InteractionResult<TRes>>((resolve) => {
      const cleanup = () => {
        this.localPending.delete(id);
      };

      const onAbort = () => {
        this.resolve(id, { status: "cancelled", reason: "Aborted" });
      };
      const onSteer = () => {
        this.resolve(id, { status: "cancelled", reason: "Steered by user" });
      };

      options?.signal?.addEventListener("abort", onAbort, { once: true });
      options?.steerSignal?.addEventListener("abort", onSteer, { once: true });
      this.localPending.set(id, entry);
      this.host.register(entry, {
        resolve: (res) => {
          options?.signal?.removeEventListener("abort", onAbort);
          options?.steerSignal?.removeEventListener("abort", onSteer);
          cleanup();
          resolve(res as InteractionResult<TRes>);
        },
      });
      if (options?.signal?.aborted) onAbort();
      else if (options?.steerSignal?.aborted) onSteer();
    });
  }

  resolve(id: string, result: InteractionResult): boolean {
    return this.localPending.has(id) && this.host.resolve(id, result);
  }
}

export function useInteractionHandlers(): void {
  const host = inject(InteractionHostService);
  inject(StateSyncServerService).useHandlers(InteractionStateSyncContract, {
    active: () => host.active,
  });
}

export {
  InteractionRequest,
  InteractionResultSchema,
  UserInputInteraction,
  type InteractionResult,
  type UserInputOption,
  type UserInputQuestion,
} from "./variants.ts";
