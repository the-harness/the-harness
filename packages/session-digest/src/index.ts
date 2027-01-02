import { brand } from "@harness/brand";
import { inject, onServiceInit } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import type { SessionId } from "@harness/session-manager/types";
import { SqliteService } from "@harness/sqlite";
import { SyncedRecordHost } from "@harness/state-sync";
import {
  deserializeValue,
  ExtensibleFields,
  serializeValue,
  type FieldKey,
} from "@harness/variants";
import {
  effectScope,
  onScopeDispose,
  shallowReactive,
  shallowReadonly,
  watchEffect,
  type EffectScope,
  type ShallowReactive,
} from "reactivity";
import { sessionDigestsTable } from "./schema.ts";
import { SessionDigest } from "./types.ts";

interface SessionDigestRow {
  readonly id: string;
  readonly digest: string;
}

interface IdRow {
  readonly id: string;
}

export interface SessionDigestStoreOptions {
  readonly onError?: (error: unknown) => void;
}

export interface SessionDigestUpdateEvent {
  readonly id: SessionId;
  readonly digest: SessionDigest;
}

export interface SessionDigestStoreHooks {
  readonly update: HookSlot<SessionDigestUpdateEvent>;
}

export class SessionDigestStore {
  readonly hooks: SessionDigestStoreHooks = {
    update: new HookSlot(),
  };
  readonly digests: ShallowReactive<ReadonlyMap<SessionId, SessionDigest>>;
  readonly host = new SyncedRecordHost<Record<string, unknown>>();

  protected readonly sqlite = inject(SqliteService);
  protected readonly digestMap = shallowReactive(new Map<SessionId, SessionDigest>());
  private readonly tracking = new Map<SessionDigest, EffectScope>();
  private readonly onError?: (error: unknown) => void;
  private disposed = false;

  constructor(options: SessionDigestStoreOptions = {}) {
    this.onError = options.onError;
    this.digests = shallowReadonly(this.digestMap) as ShallowReactive<
      ReadonlyMap<SessionId, SessionDigest>
    >;

    onServiceInit(async () => {
      await this.sqlite.ensureTable(sessionDigestsTable);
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
    return this.digestMap.get(sessionId) ?? this.add(sessionId, new SessionDigest(), false);
  }

  async load(sessionId: SessionId): Promise<SessionDigest | undefined> {
    this.assertActive();
    const cached = this.digestMap.get(sessionId);
    if (cached) return cached;
    const rows = await this.sqlite.read<SessionDigestRow>(
      "SELECT id, digest FROM session_digests WHERE id = ? LIMIT 1",
      sessionId,
    );
    const row = rows[0];
    if (!row) return undefined;
    return this.hydrateRow(row);
  }

  async loadMany(ids: readonly SessionId[]): Promise<ReadonlyMap<SessionId, SessionDigest>> {
    this.assertActive();
    const result = new Map<SessionId, SessionDigest>();
    const missing: SessionId[] = [];
    for (const id of ids) {
      const cached = this.digestMap.get(id);
      if (cached) {
        result.set(id, cached);
      } else {
        missing.push(id);
      }
    }
    if (missing.length > 0) {
      const placeholders = missing.map(() => "?").join(", ");
      const rows = await this.sqlite.read<SessionDigestRow>(
        `SELECT id, digest FROM session_digests WHERE id IN (${placeholders})`,
        ...missing,
      );
      for (const row of rows) {
        const instance = this.hydrateRow(row);
        if (instance) result.set(brand<SessionId>(row.id), instance);
      }
    }
    return result;
  }

  async findByField<TValue extends string | number>(
    key: FieldKey<SessionDigest, TValue>,
    value: TValue,
  ): Promise<readonly SessionId[]> {
    this.assertActive();
    const escaped = key.name.replaceAll('"', '""');
    const rows = await this.sqlite.read<IdRow>(
      `SELECT id FROM session_digests WHERE json_extract(digest, '$."${escaped}"') = ?`,
      value,
    );
    return rows.map((row) => brand<SessionId>(row.id));
  }

  evict(sessionId: SessionId): void {
    this.assertActive();
    const existing = this.digestMap.get(sessionId);
    if (!existing) return;
    this.tracking.get(existing)?.stop();
    this.tracking.delete(existing);
    this.host.items.delete(sessionId);
    this.digestMap.delete(sessionId);
  }

  delete(sessionId: SessionId): void {
    this.assertActive();
    this.sqlite.write("DELETE FROM session_digests WHERE id = ?", sessionId);
    const existing = this.digestMap.get(sessionId);
    if (!existing) return;
    this.tracking.get(existing)?.stop();
    this.tracking.delete(existing);
    this.host.items.delete(sessionId);
    this.digestMap.delete(sessionId);
  }

  flush(): Promise<void> {
    return this.sqlite.flush();
  }

  private hydrateRow(row: SessionDigestRow): SessionDigest | undefined {
    const id = brand<SessionId>(row.id);
    const existing = this.digestMap.get(id);
    if (existing) return existing;
    try {
      const parsed = JSON.parse(row.digest) as Record<string, unknown>;
      const instance = SessionDigest.deserialize(parsed, deserializeValue);
      return this.add(id, instance, true);
    } catch (error) {
      this.onError?.(error);
      return undefined;
    }
  }

  private assertActive(): void {
    if (this.disposed) throw new Error("SessionDigestStore is disposed");
  }

  private add(
    sessionId: SessionId,
    instance: SessionDigest,
    hydratedFromDb: boolean,
  ): SessionDigest {
    let lastRaw: string | null | undefined;
    let initialized = false;
    const syncAndPersist = () => {
      const serialized = ExtensibleFields.serialize(instance, serializeValue);
      const isEmpty = Object.keys(serialized).length === 0;
      if (isEmpty) {
        this.host.items.delete(sessionId);
      } else {
        this.host.items.set(sessionId, serialized);
      }
      const raw = isEmpty ? null : JSON.stringify(serialized);
      if (!initialized) {
        initialized = true;
        lastRaw = raw;
        if (!hydratedFromDb && raw !== null) {
          this.sqlite.write(
            `INSERT INTO session_digests (id, digest, updated_at) VALUES (?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET digest = excluded.digest, updated_at = excluded.updated_at`,
            sessionId,
            raw,
            Date.now(),
          );
          this.hooks.update.run({ id: sessionId, digest: instance });
        }
        return;
      }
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
      this.hooks.update.run({ id: sessionId, digest: instance });
    };
    const scope = effectScope(true);
    scope.run(() => watchEffect(syncAndPersist, { flush: "sync" }));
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
    onServiceInit(async () => {
      this._digest = (await this.store.load(this.id)) ?? this.store.get(this.id);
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
