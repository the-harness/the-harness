import { brand } from "@harness/brand";
import { inject, onServiceInit } from "@harness/di";
import type { SessionId } from "@harness/session-manager/types";
import { SqliteService } from "@harness/sqlite";
import { SyncedRecordHost, watchPublish } from "@harness/state-sync";
import { ExtensibleFields, type FieldKey } from "@harness/variants";
import {
  effectScope,
  onScopeDispose,
  shallowReactive,
  shallowReadonly,
  watchEffect,
  type EffectScope,
  type ShallowReactive,
} from "reactivity";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { deserializeValue, serializeValue } from "./internal.ts";
import { SessionDigest, sessionCreatedAtField, sessionWorkspaceIdField } from "./types.ts";

interface SessionDigestRow {
  readonly id: string;
  readonly digest: string;
}

export interface SessionDigestStoreOptions {
  readonly onError?: (error: unknown) => void;
}

export class SessionDigestStore {
  readonly digests: ShallowReactive<ReadonlyMap<SessionId, SessionDigest>>;
  readonly host = new SyncedRecordHost<Record<string, unknown>>();

  protected readonly sqlite = inject(SqliteService);
  protected readonly digestMap = shallowReactive(new Map<SessionId, SessionDigest>());
  private readonly tracking = new Map<SessionDigest, EffectScope>();
  private disposed = false;

  constructor(options: SessionDigestStoreOptions = {}) {
    this.digests = shallowReadonly(this.digestMap) as ShallowReactive<
      ReadonlyMap<SessionId, SessionDigest>
    >;
    const project = () => {
      const seen = new Set<SessionId>();
      for (const [id, digest] of this.digests) {
        const serialized = ExtensibleFields.serialize(digest, serializeValue);
        if (Object.keys(serialized).length === 0) continue;
        seen.add(id);
        this.host.items.set(id, serialized);
      }
      for (const id of this.host.items.keys()) {
        if (!seen.has(id)) this.host.items.delete(id);
      }
    };
    project();
    watchPublish(() => {
      for (const digest of this.digests.values()) {
        ExtensibleFields.serialize(digest);
      }
    }, project);

    onServiceInit(async () => {
      await this.sqlite.createTable(
        "session_digests",
        `
      id TEXT PRIMARY KEY, digest TEXT NOT NULL, updated_at INTEGER NOT NULL
    `,
      );
      const rows = await this.sqlite.read<SessionDigestRow>(
        "SELECT id, digest FROM session_digests ORDER BY updated_at ASC",
      );

      for (const row of rows) {
        try {
          const parsed = JSON.parse(row.digest) as Record<string, unknown>;
          const instance = SessionDigest.deserialize(parsed, deserializeValue);
          this.add(brand<SessionId>(row.id), instance);
        } catch (error) {
          options.onError?.(error);
        }
      }
    });

    onScopeDispose(() => {
      this.disposed = true;
      for (const scope of this.tracking.values()) {
        scope.stop();
      }
      this.tracking.clear();
    });
  }

  get(sessionId: SessionId): SessionDigest {
    this.assertActive();
    return this.digestMap.get(sessionId) ?? this.add(sessionId, new SessionDigest());
  }

  delete(sessionId: SessionId): boolean {
    this.assertActive();
    const existing = this.digestMap.get(sessionId);
    if (!existing) return false;
    this.sqlite.write("DELETE FROM session_digests WHERE id = ?", sessionId);
    this.tracking.get(existing)?.stop();
    this.tracking.delete(existing);
    return this.digestMap.delete(sessionId);
  }

  flush(): Promise<void> {
    return this.sqlite.flush();
  }

  initSession(id: SessionId, workspaceId: WorkspaceId): void {
    const digest = this.get(id);
    digest.set(sessionWorkspaceIdField, workspaceId);
    digest.set(sessionCreatedAtField, Date.now());
  }

  private assertActive(): void {
    if (this.disposed) throw new Error("SessionDigestStore is disposed");
  }

  private add(sessionId: SessionId, instance: SessionDigest): SessionDigest {
    let lastRaw: string | null | undefined;
    const serialize = () => {
      const serialized = ExtensibleFields.serialize(instance, serializeValue);
      return Object.keys(serialized).length === 0 ? null : JSON.stringify(serialized);
    };
    const persist = () => {
      if (lastRaw === undefined) {
        lastRaw = serialize();
        return;
      }
      const raw = serialize();
      if (raw === lastRaw) return;
      if (raw === null) {
        this.sqlite.write("DELETE FROM session_digests WHERE id = ?", sessionId);
      } else {
        this.sqlite.write(
          `INSERT INTO session_digests (id, digest, updated_at) VALUES (?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET digest = excluded.digest, updated_at = excluded.updated_at`,
          sessionId,
          raw,
          Date.now(),
        );
      }
      lastRaw = raw;
    };
    const scope = effectScope(true);
    scope.run(() => watchEffect(persist, { flush: "sync" }));
    this.tracking.set(instance, scope);
    this.digestMap.set(sessionId, instance);
    return instance;
  }
}

export interface SessionDigestServiceOptions {
  readonly id: SessionId;
}

export class SessionDigestService {
  readonly id: SessionId;
  private _digest?: SessionDigest;

  protected readonly store = inject(SessionDigestStore);

  get digest(): SessionDigest {
    if (!this._digest) throw new Error("SessionDigestService is not initialized yet.");
    return this._digest;
  }

  constructor(options: SessionDigestServiceOptions) {
    this.id = options.id;
    onServiceInit(() => {
      this._digest = this.store.get(this.id);
    });
  }

  get<TValue>(key: FieldKey<SessionDigest, TValue>): TValue | undefined {
    return this.digest.get(key);
  }

  has<TValue>(key: FieldKey<SessionDigest, TValue>): boolean {
    return this.digest.has(key);
  }

  set<TValue>(key: FieldKey<SessionDigest, TValue>, value: TValue): this {
    this.digest.set(key, value);
    return this;
  }

  delete<TValue>(key: FieldKey<SessionDigest, TValue>): boolean {
    return this.digest.delete(key);
  }
}

export { SessionDigest } from "./types.ts";
