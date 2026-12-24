import { brand } from "@harness/brand";
import { inject, onServiceInit, optionalInject } from "@harness/di";
import type { MessageId } from "@harness/llm";
import { UnknownModelUsageSource, type ModelId, type ModelProviderId } from "@harness/model";
import { ModelPricingService, type UsageCost } from "@harness/model-pricing";
import { SessionDigestStore } from "@harness/session-digest";
import { sessionWorkspaceIdField } from "@harness/session-digest/types";
import { SessionManager, type SessionId } from "@harness/session-manager";
import { SqliteService } from "@harness/sqlite";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import type { SQLInputValue } from "node:sqlite";
import { onScopeDispose, shallowReactive, shallowRef, type ShallowReactive } from "reactivity";
import { aggregateGroups, aggregateRows } from "./aggregation.ts";
import {
  INSERT_RECORD_SQL,
  resolveSourcePath,
  resolveSourceType,
  rowToRecord,
  rowToUsage,
  serializeRecordParams,
  type TokenUsageRow,
} from "./codec.ts";
import { tokenUsageRecordsTable } from "./schema.ts";
import type {
  TokenUsageAggregation,
  TokenUsageGroupQuery,
  TokenUsageQuery,
  TokenUsageRecord,
  TokenUsageRecordCursor,
  TokenUsageRecordFilter,
  TokenUsageRecordInput,
  TokenUsageRecordsPage,
  TokenUsageRepriceFilter,
  TokenUsageRepriceResult,
  TokenUsageSlice,
} from "./types.ts";

interface ActiveFamilyCache {
  readonly rootSessionId: SessionId;
  readonly records: ShallowReactive<TokenUsageRecord[]>;
  readonly recordIds: Set<string>;
  clearedDuringLoad?: Set<SessionId>;
  refCount: number;
  loadPromise?: Promise<void>;
}

export interface FamilyCacheHandle {
  readonly rootSessionId: SessionId;
  readonly records: ShallowReactive<TokenUsageRecord[]>;
  release(): void;
}

const DEFAULT_PAGE_LIMIT = 50;

function escapeSqlLike(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
}

function buildWhereClause(
  filter: Omit<TokenUsageRecordFilter, "limit" | "offset" | "order" | "cursor">,
  keyset?: { readonly cursor: TokenUsageRecordCursor; readonly order: "asc" | "desc" },
): {
  readonly clause: string;
  readonly params: SQLInputValue[];
} {
  const conditions: string[] = [];
  const params: SQLInputValue[] = [];

  if (filter.timeRange?.from !== undefined) {
    conditions.push("created_at >= ?");
    params.push(filter.timeRange.from);
  }
  if (filter.timeRange?.to !== undefined) {
    conditions.push("created_at <= ?");
    params.push(filter.timeRange.to);
  }
  if (filter.workspaceId !== undefined) {
    conditions.push("workspace_id = ?");
    params.push(filter.workspaceId);
  }
  if (filter.sessionId !== undefined) {
    conditions.push("session_id = ?");
    params.push(filter.sessionId);
  }
  if (filter.rootSessionId !== undefined) {
    conditions.push("root_session_id = ?");
    params.push(filter.rootSessionId);
  }
  if (filter.providerId !== undefined) {
    conditions.push("provider_id = ?");
    params.push(filter.providerId);
  }
  if (filter.modelId !== undefined) {
    conditions.push("model_id = ?");
    params.push(filter.modelId);
  }
  if (filter.sourceType !== undefined) {
    conditions.push("source_type = ?");
    params.push(filter.sourceType);
  }
  if (filter.sourcePathPrefix !== undefined) {
    const normalized = filter.sourcePathPrefix.replace(/\/+$/, "");
    conditions.push("(source_path = ? OR source_path LIKE ? ESCAPE '\\')");
    params.push(normalized, `${escapeSqlLike(normalized)}/%`);
  }
  if (filter.statuses !== undefined && filter.statuses.length > 0) {
    const placeholders = filter.statuses.map(() => "?").join(", ");
    conditions.push(`status IN (${placeholders})`);
    params.push(...filter.statuses);
  }
  if (filter.unpricedOnly) {
    conditions.push("cost_amount IS NULL");
  }
  const trimmedSearch = filter.search?.trim();
  if (trimmedSearch) {
    const pattern = `%${escapeSqlLike(trimmedSearch.toLowerCase())}%`;
    conditions.push(
      "(LOWER(model_id) LIKE ? ESCAPE '\\' OR LOWER(provider_id) LIKE ? ESCAPE '\\' OR LOWER(source_type) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(session_id, '')) LIKE ? ESCAPE '\\' OR LOWER(source_json) LIKE ? ESCAPE '\\')",
    );
    params.push(pattern, pattern, pattern, pattern, pattern);
  }
  if (keyset !== undefined) {
    const op = keyset.order === "asc" ? ">" : "<";
    conditions.push(`(created_at ${op} ? OR (created_at = ? AND id ${op} ?))`);
    params.push(keyset.cursor.createdAt, keyset.cursor.createdAt, keyset.cursor.id);
  }

  return {
    clause: conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "",
    params,
  };
}

export class TokenUsageStore {
  protected readonly sqlite = inject(SqliteService);
  protected readonly sessions = optionalInject(SessionManager);
  protected readonly digests = optionalInject(SessionDigestStore);
  protected readonly pricing = optionalInject(ModelPricingService);

  private readonly activeFamilies = new Map<SessionId, ActiveFamilyCache>();
  private readonly revisionRef = shallowRef(0);
  private disposed = false;

  get revision(): number {
    return this.revisionRef.value;
  }

  constructor() {
    onServiceInit(async () => {
      await this.sqlite.ensureTable(tokenUsageRecordsTable);
      if (!this.disposed) {
        this.revisionRef.value += 1;
      }
    });

    onScopeDispose(() => {
      this.disposed = true;
      this.activeFamilies.clear();
    });
  }

  record(entry: TokenUsageRecordInput): TokenUsageRecord {
    this.assertActive();

    const id = entry.id ?? crypto.randomUUID();
    const createdAt = entry.createdAt ?? Date.now();
    const sessionId = entry.sessionId;
    const parentSessionId =
      entry.parentSessionId ??
      (sessionId !== undefined ? this.resolveParentSessionId(sessionId) : undefined);
    const rootSessionId =
      entry.rootSessionId ??
      (sessionId !== undefined ? this.resolveRootSessionId(sessionId, parentSessionId) : undefined);
    const workspaceId = entry.workspaceId ?? this.resolveWorkspaceId(sessionId, rootSessionId);
    const source = entry.source ?? UnknownModelUsageSource.create({});
    const sourceType = resolveSourceType(source);
    const sourcePath = resolveSourcePath(source);
    const cost =
      entry.cost ??
      this.pricing?.price({
        providerId: entry.providerId,
        modelId: entry.modelId,
        servedModelId: entry.servedModelId,
        usage: entry.usage,
        createdAt,
      });

    const record: TokenUsageRecord = {
      id,
      ...(sessionId !== undefined ? { sessionId } : {}),
      ...(parentSessionId !== undefined ? { parentSessionId } : {}),
      ...(rootSessionId !== undefined ? { rootSessionId } : {}),
      ...(workspaceId !== undefined ? { workspaceId } : {}),
      ...(entry.messageId !== undefined ? { messageId: brand<MessageId>(entry.messageId) } : {}),
      sourceType,
      sourcePath,
      source,
      providerId: entry.providerId,
      modelId: entry.modelId,
      ...(entry.servedModelId !== undefined ? { servedModelId: entry.servedModelId } : {}),
      status: entry.status,
      usage: entry.usage,
      ...(cost !== undefined ? { cost } : {}),
      createdAt,
    };

    this.sqlite.write(INSERT_RECORD_SQL, ...serializeRecordParams(record));
    this.revisionRef.value += 1;

    if (rootSessionId !== undefined) {
      const family = this.activeFamilies.get(rootSessionId);
      if (family && !family.recordIds.has(record.id)) {
        family.recordIds.add(record.id);
        family.records.push(record);
      }
    }

    return record;
  }

  async reprice(filter: TokenUsageRepriceFilter = {}): Promise<TokenUsageRepriceResult> {
    this.assertActive();

    const { clause, params } = buildWhereClause(filter);
    const rows = await this.sqlite.read<TokenUsageRow>(
      `SELECT * FROM token_usage_records ${clause} ORDER BY created_at ASC`,
      ...params,
    );

    if (this.disposed) return { repriced: 0, skipped: rows.length };
    if (!this.pricing) return { repriced: 0, skipped: rows.length };

    const updates: Array<{ readonly row: TokenUsageRow; readonly cost: UsageCost }> = [];
    let skipped = 0;

    for (const row of rows) {
      const cost = this.pricing.price({
        providerId: brand<ModelProviderId>(row.provider_id),
        modelId: brand<ModelId>(row.model_id),
        servedModelId: row.served_model_id ?? undefined,
        usage: rowToUsage(row),
        createdAt: row.created_at,
      });
      if (cost === undefined) {
        skipped += 1;
        continue;
      }
      updates.push({ row, cost });
    }

    // Enqueue all updates in a single synchronous loop so SqliteService commits them atomically.
    for (const { row, cost } of updates) {
      this.sqlite.write(
        "UPDATE token_usage_records SET cost_amount = ?, cost_currency = ?, cost_json = ? WHERE id = ?",
        cost.amount,
        cost.currency,
        JSON.stringify(cost),
        row.id,
      );
      if (row.root_session_id !== null) {
        const family = this.activeFamilies.get(brand<SessionId>(row.root_session_id));
        if (family) {
          const idx = family.records.findIndex((candidate) => candidate.id === row.id);
          if (idx !== -1) {
            family.records[idx] = { ...family.records[idx]!, cost };
          }
        }
      }
    }

    if (updates.length > 0) {
      this.revisionRef.value += 1;
    }

    return { repriced: updates.length, skipped };
  }

  async query(filter: TokenUsageQuery = {}): Promise<TokenUsageAggregation> {
    this.assertActive();

    const { clause, params } = buildWhereClause(filter);
    const rows = await this.sqlite.read<TokenUsageRow>(
      `SELECT * FROM token_usage_records ${clause} ORDER BY created_at ASC`,
      ...params,
    );
    return aggregateRows(rows, filter);
  }

  async queryGroups(filter: TokenUsageGroupQuery): Promise<readonly TokenUsageSlice[]> {
    this.assertActive();

    const { clause, params } = buildWhereClause(filter);
    const rows = await this.sqlite.read<TokenUsageRow>(
      `SELECT * FROM token_usage_records ${clause} ORDER BY created_at ASC`,
      ...params,
    );
    return aggregateGroups(rows, filter);
  }

  async queryRecords(filter: TokenUsageRecordFilter = {}): Promise<readonly TokenUsageRecord[]> {
    this.assertActive();

    const dir = filter.order === "asc" ? "asc" : "desc";
    const orderSql = dir === "asc" ? "ASC" : "DESC";
    const { clause, params } = buildWhereClause(
      filter,
      filter.cursor !== undefined ? { cursor: filter.cursor, order: dir } : undefined,
    );
    const parts = [
      `SELECT * FROM token_usage_records ${clause} ORDER BY created_at ${orderSql}, id ${orderSql}`,
    ];
    if (filter.limit !== undefined) {
      parts.push("LIMIT ?");
      params.push(filter.limit);
      if (filter.offset !== undefined) {
        parts.push("OFFSET ?");
        params.push(filter.offset);
      }
    } else if (filter.offset !== undefined) {
      parts.push("LIMIT -1 OFFSET ?");
      params.push(filter.offset);
    }

    const rows = await this.sqlite.read<TokenUsageRow>(parts.join(" "), ...params);
    return rows.map(rowToRecord);
  }

  async queryRecordsPage(filter: TokenUsageRecordFilter = {}): Promise<TokenUsageRecordsPage> {
    this.assertActive();

    const dir = filter.order === "asc" ? "asc" : "desc";
    const orderSql = dir === "asc" ? "ASC" : "DESC";
    const limit = Math.max(1, Math.floor(filter.limit ?? DEFAULT_PAGE_LIMIT));
    const { clause, params } = buildWhereClause(
      filter,
      filter.cursor !== undefined ? { cursor: filter.cursor, order: dir } : undefined,
    );

    params.push(limit + 1);
    const rows = await this.sqlite.read<TokenUsageRow>(
      `SELECT * FROM token_usage_records ${clause} ORDER BY created_at ${orderSql}, id ${orderSql} LIMIT ?`,
      ...params,
    );

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const records = pageRows.map(rowToRecord);
    const last = pageRows.at(-1);
    const nextCursor =
      hasMore && last !== undefined ? { createdAt: last.created_at, id: last.id } : undefined;

    return {
      records,
      ...(nextCursor !== undefined ? { nextCursor } : {}),
      hasMore,
    };
  }

  clearSession(sessionId: SessionId): void {
    this.assertActive();

    this.sqlite.write("DELETE FROM token_usage_records WHERE session_id = ?", sessionId);
    this.revisionRef.value += 1;
    for (const family of this.activeFamilies.values()) {
      family.clearedDuringLoad?.add(sessionId);
      let changed = false;
      const kept: TokenUsageRecord[] = [];
      for (const record of family.records) {
        if (record.sessionId === sessionId) {
          family.recordIds.delete(record.id);
          changed = true;
        } else {
          kept.push(record);
        }
      }
      if (changed) {
        family.records.splice(0, family.records.length, ...kept);
      }
    }
  }

  flush(): Promise<void> {
    return this.sqlite.flush();
  }

  resolveParentSessionId(sessionId: SessionId): SessionId | undefined {
    return this.sessions?.sessions.get(sessionId)?.parentId;
  }

  resolveRootSessionId(sessionId: SessionId, knownParentId?: SessionId): SessionId {
    const visited = new Set<SessionId>([sessionId]);
    let current: SessionId = sessionId;
    let parent = this.sessions?.sessions.get(current)?.parentId ?? knownParentId;

    while (parent !== undefined && !visited.has(parent)) {
      visited.add(parent);
      current = parent;
      parent = this.sessions?.sessions.get(current)?.parentId;
    }

    return current;
  }

  async acquireFamily(rootSessionId: SessionId): Promise<FamilyCacheHandle> {
    this.assertActive();

    let cache = this.activeFamilies.get(rootSessionId);
    if (!cache) {
      const created: ActiveFamilyCache = {
        rootSessionId,
        records: shallowReactive<TokenUsageRecord[]>([]),
        recordIds: new Set<string>(),
        clearedDuringLoad: new Set<SessionId>(),
        refCount: 1,
      };
      this.activeFamilies.set(rootSessionId, created);
      created.loadPromise = this.loadFamilyCache(created);
      cache = created;
    } else {
      cache.refCount += 1;
    }

    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      const current = this.activeFamilies.get(rootSessionId);
      if (current !== cache) return;
      current.refCount -= 1;
      if (current.refCount <= 0) {
        this.activeFamilies.delete(rootSessionId);
      }
    };

    try {
      await cache.loadPromise;
    } catch (error) {
      release();
      throw error;
    }

    return {
      rootSessionId,
      records: cache.records,
      release,
    };
  }

  private async loadFamilyCache(cache: ActiveFamilyCache): Promise<void> {
    try {
      const rows = await this.sqlite.read<TokenUsageRow>(
        "SELECT * FROM token_usage_records WHERE root_session_id = ? ORDER BY created_at ASC, rowid ASC",
        cache.rootSessionId,
      );
      if (this.disposed || this.activeFamilies.get(cache.rootSessionId) !== cache) return;

      const cleared = cache.clearedDuringLoad;
      const historical: TokenUsageRecord[] = [];
      for (const row of rows) {
        if (row.session_id !== null && cleared?.has(brand<SessionId>(row.session_id))) continue;
        if (cache.recordIds.has(row.id)) continue;
        cache.recordIds.add(row.id);
        historical.push(rowToRecord(row));
      }

      if (historical.length > 0) {
        const merged = [...historical, ...cache.records].sort((a, b) => a.createdAt - b.createdAt);
        cache.records.splice(0, cache.records.length, ...merged);
      }
    } finally {
      cache.clearedDuringLoad = undefined;
    }
  }

  private resolveWorkspaceId(
    sessionId?: SessionId,
    rootSessionId?: SessionId,
  ): WorkspaceId | undefined {
    const direct = sessionId
      ? this.digests?.digests.get(sessionId)?.get(sessionWorkspaceIdField)
      : undefined;
    if (direct !== undefined) return direct;
    if (rootSessionId !== undefined && rootSessionId !== sessionId) {
      return this.digests?.digests.get(rootSessionId)?.get(sessionWorkspaceIdField);
    }
    return undefined;
  }

  private assertActive(): void {
    if (this.disposed) throw new Error("TokenUsageStore is disposed");
  }
}
