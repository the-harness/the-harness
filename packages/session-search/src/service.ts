import { brand } from "@harness/brand";
import { sessionUpdatedAtField } from "@harness/session-digest/types";
import { Context } from "@harness/context";
import { inject, onServiceInit, optionalInject } from "@harness/di";
import { HarnessIdentityService } from "@harness/harness-identity";
import type { Message, MessageId } from "@harness/llm";
import { SessionDigestStore } from "@harness/session-digest";
import {
  SessionOriginField,
  sessionCreatedAtField,
  sessionParentIdField,
  sessionWorkspaceIdField,
} from "@harness/session-digest/types";
import { SessionDraftService } from "@harness/session-draft";
import { SessionManager, type SessionId } from "@harness/session-manager";
import { SessionRuntimeManager } from "@harness/session-runtime";
import { sessionTitleField } from "@harness/session-title/types";
import { SqliteService } from "@harness/sqlite";
import {
  sessionSearchConfigTable,
  sessionSearchDocsTable,
  sessionSearchStateTable,
} from "./schema.ts";
import { WorkspaceCatalog, workspaceFolders, type WorkspaceId } from "@harness/workspace-catalog";
import { onScopeDispose } from "reactivity";
import {
  decodeStoredText,
  deserializeTreeNodeMessages,
  encodeStoredText,
  extractDocsFromMessages,
  extractFullMessageText,
  isSearchableMessage,
  resolveLayerConfig,
  SEARCH_MESSAGE_TYPES,
  type ExtractedDoc,
} from "./extract.ts";
import {
  computeSearchScore,
  extractCjkGrams,
  extractCjkRuns,
  extractRegexLiterals,
  extractSnippet,
  isCjk,
  matchLexical,
  matchTitle,
  parseSearchQuery,
} from "./match.ts";
import {
  DEFAULT_EXCLUDED_LAYERS,
  DEFAULT_SEARCH_LAYERS,
  type FailureHit,
  type FailuresPage,
  type FileHistoryHit,
  type FileHistoryPage,
  type FindSessionsOptions,
  type FindSessionsPage,
  type GetFailuresOptions,
  type GetFileHistoryOptions,
  type GetMessageContextOptions,
  type GetOverviewOptions,
  type GetRawMessageOptions,
  type GetSessionMessagesOptions,
  type LayerIndexConfig,
  type MessageContextResult,
  type OverviewSessionInfo,
  type OverviewWorkspaceInfo,
  type RawMessageResult,
  type SearchContextMessage,
  type SearchCursor,
  type SearchHit,
  type SearchLayer,
  type SearchMatchOptions,
  type SearchMessageType,
  type SearchOverviewResult,
  type SearchScope,
  type SearchSessionHitsOptions,
  type SearchSessionHitsPage,
  type SearchSessionsEvent,
  type SearchSessionsOptions,
  type SearchSessionsPage,
  type SearchSort,
  type SessionMessagesPage,
  type SessionSearchConfig,
  type SessionSearchMatch,
} from "./types.ts";

interface TreeBranchRow {
  readonly id: string;
  readonly head_node_id: string | null;
}

interface TreeNodeRow {
  readonly id: string;
  readonly parent_id: string | null;
  readonly idx: number;
  readonly value: string;
  readonly created_at: number;
}

interface SearchStateRow {
  readonly session_id: string;
  readonly indexed_head_id: string | null;
}

interface SearchDocRow {
  readonly id: number;
  readonly node_id: string;
  readonly session_id: string;
  readonly seq: number;
  readonly batch_index: number;
  readonly msg_index: number;
  readonly message_id: string;
  readonly type: SearchMessageType;
  readonly timestamp: number;
  readonly surface: string;
  readonly text_preview: string | Uint8Array;
  readonly tool_name: string | null;
  readonly file_path: string | null;
  readonly is_error: number;
}

export function ftsTableName(type: SearchMessageType): string {
  return `session_search_fts_${type}`;
}

export function cjkFtsTableName(type: SearchMessageType): string {
  return `session_search_cjk_${type}`;
}

function quoteFtsToken(token: string): string {
  return `"${token.replaceAll('"', '""')}"`;
}

const MAX_TRIGRAMS_PER_TERM = 24;

function trigramTermExpr(term: string): string | null {
  const points = Array.from(term);
  if (points.length < 3) return null;
  const seen = new Set<string>();
  const grams: string[] = [];
  for (let i = 0; i + 2 < points.length && grams.length < MAX_TRIGRAMS_PER_TERM; i++) {
    const gram = `${points[i]!}${points[i + 1]!}${points[i + 2]!}`;
    if (!seen.has(gram)) {
      seen.add(gram);
      grams.push(quoteFtsToken(gram));
    }
  }
  return grams.length === 1 ? grams[0]! : `(${grams.join(" AND ")})`;
}

function cjkTermExpr(term: string): string | null {
  const runs = extractCjkRuns(term);
  if (runs.length === 0) return null;
  const parts: string[] = [];
  for (const run of runs) {
    const points = Array.from(run);
    if (points.length === 1) {
      parts.push(`${quoteFtsToken(points[0]!)}*`);
    } else if (points.length === 2) {
      parts.push(quoteFtsToken(run));
    } else {
      for (let i = 0; i + 1 < points.length; i++) {
        parts.push(quoteFtsToken(`${points[i]!}${points[i + 1]!}`));
      }
    }
  }
  return parts.length === 1 ? parts[0]! : `(${parts.join(" AND ")})`;
}

export function buildFtsMatchQuery(
  query: string,
  options?: { readonly mode?: "and" | "or"; readonly regex?: boolean },
): string | null {
  if (options?.regex) {
    const tokens = extractRegexLiterals(query).map(trigramTermExpr).filter((e): e is string => e !== null);
    if (tokens.length === 0) return null;
    return tokens.join(" AND ");
  }

  const mode = options?.mode ?? "and";
  const parsed = parseSearchQuery(query);
  if (parsed.branches.length === 0) return null;

  if (mode === "or" && parsed.branches.length === 1 && !parsed.isBoolean) {
    const exprs = parsed.branches[0]!.positive
      .map((c) => trigramTermExpr(c.text))
      .filter((e): e is string => e !== null);
    if (exprs.length === 0) return null;
    return exprs.join(" OR ");
  }

  const branchExprs: string[] = [];
  for (const branch of parsed.branches) {
    const pos = branch.positive
      .map((c) => trigramTermExpr(c.text))
      .filter((e): e is string => e !== null);
    if (pos.length === 0) return null;
    let expr = pos.join(" AND ");
    const neg = branch.negative
      .map((c) => trigramTermExpr(c.text))
      .filter((e): e is string => e !== null);
    for (const n of neg) {
      expr = `${expr} NOT ${n}`;
    }
    branchExprs.push(parsed.branches.length > 1 ? `(${expr})` : expr);
  }
  return branchExprs.join(" OR ");
}

export function buildCjkMatchQuery(
  query: string,
  options?: { readonly mode?: "and" | "or" },
): string | null {
  const mode = options?.mode ?? "and";
  const parsed = parseSearchQuery(query);
  if (parsed.branches.length === 0) return null;

  if (mode === "or" && parsed.branches.length === 1 && !parsed.isBoolean) {
    const positives = parsed.branches[0]!.positive;
    const exprs = positives.map((c) => cjkTermExpr(c.text));
    if (exprs.some((e) => e === null)) return null;
    return (exprs as string[]).join(" OR ");
  }

  const branchExprs: string[] = [];
  for (const branch of parsed.branches) {
    const pos = branch.positive
      .map((c) => cjkTermExpr(c.text))
      .filter((e): e is string => e !== null);
    if (pos.length === 0) return null;
    let expr = pos.join(" AND ");
    const neg = branch.negative
      .filter((c) => isCjk(c.text))
      .map((c) => cjkTermExpr(c.text))
      .filter((e): e is string => e !== null);
    for (const n of neg) {
      expr = `${expr} NOT ${n}`;
    }
    branchExprs.push(parsed.branches.length > 1 ? `(${expr})` : expr);
  }
  return branchExprs.join(" OR ");
}

function normalizePathForMatch(p: string): string {
  return p.replace(/\\/g, "/").replace(/\/+$/, "");
}

function matchesFilePathFilter(filePath: string | undefined | null, filters: readonly string[]): boolean {
  if (!filePath) return false;
  const norm = normalizePathForMatch(filePath);
  for (const f of filters) {
    const target = normalizePathForMatch(f);
    if (!target) continue;
    if (norm === target || norm.endsWith(`/${target}`)) return true;
  }
  return false;
}

function matchesScopeFilters(
  meta: {
    readonly timestamp: number;
    readonly toolName?: string | null;
    readonly filePath?: string | null;
    readonly isError?: boolean;
  },
  scope?: SearchScope,
): boolean {
  if (!scope) return true;
  if (scope.after !== undefined && meta.timestamp < scope.after) return false;
  if (scope.before !== undefined && meta.timestamp > scope.before) return false;
  if (scope.toolNames && scope.toolNames.length > 0) {
    if (!meta.toolName || !scope.toolNames.includes(meta.toolName)) return false;
  }
  if (scope.filePaths && scope.filePaths.length > 0) {
    if (!matchesFilePathFilter(meta.filePath, scope.filePaths)) return false;
  }
  if (scope.errorsOnly && !meta.isError) return false;
  return true;
}

function truncateSnippet(value: string | Uint8Array, maxLength = 240): string {
  const text = decodeStoredText(value);
  return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
}

function toContextMessage(row: SearchDocRow, maxLength = 240): SearchContextMessage {
  const snippet = truncateSnippet(row.text_preview, maxLength);
  return {
    sessionId: brand<SessionId>(row.session_id),
    layer: row.type,
    seq: row.seq,
    batchIndex: row.batch_index,
    messageId: brand<MessageId>(row.message_id),
    timestamp: row.timestamp,
    snippet,
    ...(row.tool_name ? { toolName: row.tool_name } : {}),
    ...(row.file_path ? { filePath: row.file_path } : {}),
    ...(row.is_error ? { isError: true } : {}),
  };
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw signal.reason instanceof Error
      ? signal.reason
      : new DOMException("Search aborted", "AbortError");
  }
}

function resolveOriginType(digestStore: SessionDigestStore | undefined, id: SessionId): string | undefined {
  const origin = digestStore?.digests.get(id)?.get(SessionOriginField);
  if (!origin) return undefined;
  return (origin.constructor as { readonly variantType?: string }).variantType;
}

function resolveEffectiveLayers(
  layers?: readonly SearchLayer[],
  excludeLayers?: readonly SearchLayer[],
): SearchLayer[] {
  const ordered = layers && layers.length > 0 ? layers : DEFAULT_SEARCH_LAYERS;
  const excluded = new Set(excludeLayers ?? DEFAULT_EXCLUDED_LAYERS);
  return ordered.filter((layer, idx) => !excluded.has(layer) && ordered.indexOf(layer) === idx);
}

function makeHandleKey(options: SearchSessionsOptions): string {
  return JSON.stringify({
    q: options.query.trim(),
    matchCase: Boolean(options.matchCase),
    wholeWord: Boolean(options.wholeWord),
    regex: Boolean(options.regex),
    scope: options.scope ?? null,
    layers: options.layers ?? null,
    excludeLayers: options.excludeLayers ?? null,
    sort: options.sort ?? null,
    maxHitsPerSession: options.maxHitsPerSession ?? 1,
    contextLimit: options.contextLimit ?? 0,
    fallback: options.fallback ?? "none",
  });
}

interface SearchSessionInfo {
  readonly id: SessionId;
  readonly workspaceId: WorkspaceId;
  readonly parentId?: SessionId;
  readonly title?: string;
  readonly updatedAt: number;
  readonly draft?: true;
  readonly origin?: string;
}

function readSearchSessionInfo(
  id: SessionId,
  digestStore?: SessionDigestStore,
  drafts?: SessionDraftService,
): SearchSessionInfo {
  const digest = digestStore?.digests.get(id);
  const createdAt = digest?.get(sessionCreatedAtField) ?? 0;
  return {
    id,
    workspaceId: digest?.get(sessionWorkspaceIdField) ?? brand<WorkspaceId>(""),
    parentId: digest?.get(sessionParentIdField),
    title: digest?.get(sessionTitleField),
    updatedAt: digest?.get(sessionUpdatedAtField) ?? createdAt,
    draft: drafts?.isDraft(id) ? (true as const) : undefined,
    origin: resolveOriginType(digestStore, id),
  };
}

function toSessionSearchMatch(
  summary: SearchSessionInfo,
  layer: SearchLayer,
  hits: SearchHit[],
  maxHitsPerSession: number,
): SessionSearchMatch {
  hits.sort((a, b) => b.score - a.score || b.timestamp - a.timestamp || b.seq - a.seq);
  return {
    sessionId: summary.id,
    workspaceId: summary.workspaceId,
    parentId: summary.parentId,
    origin: summary.origin,
    title: summary.title,
    updatedAt: summary.updatedAt,
    layer,
    score: hits[0]!.score,
    topHits: hits.slice(0, maxHitsPerSession),
    hasMoreHits: hits.length > maxHitsPerSession,
    totalHits: hits.length,
  };
}

function matchExtractedDocs(
  docs: readonly ExtractedDoc[],
  options: {
    readonly sessionId: SessionId;
    readonly query: string;
    readonly matchOptions?: SearchMatchOptions;
    readonly now: number;
    readonly sort?: SearchSort;
    readonly scope?: SearchScope;
    readonly mode?: "and" | "or";
    readonly source: "persisted" | "live";
    readonly batchIndex: number;
    readonly seqForDoc: (doc: ExtractedDoc, index: number) => number;
    readonly filterType?: (type: SearchMessageType) => boolean;
  },
): SearchHit[] {
  const hits: SearchHit[] = [];
  for (let i = 0; i < docs.length; i++) {
    const doc = docs[i]!;
    if (options.filterType && !options.filterType(doc.type)) continue;
    if (!matchesScopeFilters(doc, options.scope)) continue;
    const matched = matchLexical(doc.text, options.query, {
      ...options.matchOptions,
      mode: options.mode,
    });
    if (!matched) continue;
    const score = computeSearchScore(matched.quality, doc.timestamp, options.now, options.sort);
    const snippetData = extractSnippet(doc.text, matched.matchRanges);
    hits.push({
      sessionId: options.sessionId,
      layer: doc.type,
      seq: options.seqForDoc(doc, i),
      batchIndex: options.batchIndex,
      messageId: doc.messageId,
      timestamp: doc.timestamp,
      snippet: snippetData.snippet,
      matchRanges: snippetData.matchRanges,
      score,
      source: options.source,
      ...(doc.toolName ? { toolName: doc.toolName } : {}),
      ...(doc.filePath ? { filePath: doc.filePath } : {}),
      ...(doc.isError ? { isError: true } : {}),
    });
  }
  return hits;
}

class SearchHandle {
  readonly seenSessionIds = new Set<SessionId>();
  readonly controller = new AbortController();

  private readonly layerResults = new Map<number, SessionSearchMatch[]>();
  private layerIndex = 0;
  private innerOffset = 0;
  private disposed = false;
  lastUsedAt = Date.now();

  constructor(
    readonly generation: number,
    private readonly defaultLimit: number,
    readonly activeLayers: readonly SearchLayer[],
    private readonly evaluator: (
      layer: SearchLayer,
      seen: Set<SessionId>,
      signal: AbortSignal,
    ) => Promise<SessionSearchMatch[]>,
  ) {
  }

  abort(): void {
    if (!this.disposed) {
      this.disposed = true;
      this.controller.abort();
    }
  }

  async seekTo(cursor: SearchCursor, signal?: AbortSignal): Promise<void> {
    this.layerIndex = Math.min(this.activeLayers.length, Math.max(0, cursor.layerIndex));
    this.innerOffset = Math.max(0, cursor.innerOffset);
    const combinedSignal = signal
      ? AbortSignal.any([this.controller.signal, signal])
      : this.controller.signal;
    for (let index = 0; index < this.layerIndex; index++) {
      throwIfAborted(combinedSignal);
      const items = await this.evaluator(
        this.activeLayers[index]!,
        this.seenSessionIds,
        combinedSignal,
      );
      this.layerResults.set(index, items);
      for (const item of items) this.seenSessionIds.add(item.sessionId);
    }
  }

  async *streamNextPage(options?: {
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }): AsyncIterable<SearchSessionsEvent> {
    this.lastUsedAt = Date.now();
    const limit = Math.max(1, options?.limit ?? this.defaultLimit);
    const signal = options?.signal
      ? AbortSignal.any([this.controller.signal, options.signal])
      : this.controller.signal;

    const collected: SessionSearchMatch[] = [];

    while (collected.length < limit && this.layerIndex < this.activeLayers.length) {
      throwIfAborted(signal);
      const layer = this.activeLayers[this.layerIndex]!;
      let items = this.layerResults.get(this.layerIndex);
      if (!items) {
        items = await this.evaluator(layer, this.seenSessionIds, signal);
        this.layerResults.set(this.layerIndex, items);
        for (const item of items) this.seenSessionIds.add(item.sessionId);
      }

      const slice = items.slice(this.innerOffset, this.innerOffset + (limit - collected.length));
      if (slice.length > 0) {
        collected.push(...slice);
        this.innerOffset += slice.length;
        yield { type: "layer", layer, items: slice };
      }

      if (this.innerOffset >= items.length) {
        this.layerIndex++;
        this.innerOffset = 0;
        if (collected.length < limit && this.layerIndex < this.activeLayers.length) {
          await yieldToEventLoop();
        }
      }
    }

    const current = this.layerResults.get(this.layerIndex);
    const hasMore =
      this.layerIndex < this.activeLayers.length &&
      (!current || this.innerOffset < current.length);

    yield {
      type: "done",
      page: {
        items: collected,
        nextCursor: hasMore
          ? {
              layerIndex: this.layerIndex,
              innerOffset: this.innerOffset,
              generation: this.generation,
            }
          : null,
        hasMore,
      },
    };
  }

  async nextPage(options?: {
    readonly limit?: number;
    readonly signal?: AbortSignal;
  }): Promise<SearchSessionsPage> {
    for await (const event of this.streamNextPage(options)) {
      if (event.type === "done") return event.page;
    }
    return { items: [], nextCursor: null, hasMore: false };
  }
}

const INDEX_DEBOUNCE_MS = 250;
const INDEX_SLICE_MS = 40;
const MAX_SEARCH_HANDLES = 4;
const SEARCH_HANDLE_TTL_MS = 60_000;
const MAX_CANDIDATES_PER_LAYER = 2_000;
const MAX_DOCS_PER_LAYER = 10_000;
const SMALL_SCOPE_THRESHOLD = 10;
const SHORT_QUERY_SCAN_LIMIT = 3_000;

export class SessionSearchService {
  private readonly sqlite = inject(SqliteService);
  private readonly sessions = optionalInject(SessionManager);
  private readonly manager = optionalInject(SessionManager);
  private readonly runtimes = optionalInject(SessionRuntimeManager);
  private readonly digestStore = optionalInject(SessionDigestStore);
  private readonly drafts = optionalInject(SessionDraftService);
  private readonly workspaces = optionalInject(WorkspaceCatalog);
  private readonly identity = optionalInject(HarnessIdentityService);
  private layerConfigs: Partial<Record<SearchMessageType, LayerIndexConfig>> = {};

  private readonly pendingSyncTimers = new Map<SessionId, ReturnType<typeof setTimeout>>();
  private readonly inflightSyncs = new Map<string, Promise<void>>();
  private readonly handles = new Map<string, SearchHandle>();
  private nextHandleGeneration = Date.now();
  private readonly readyPromise: Promise<void>;
  private resolveReady!: () => void;

  constructor() {
    this.readyPromise = new Promise((resolve) => {
      this.resolveReady = resolve;
    });

    onServiceInit(async () => {
      await this.initSchema();
      this.resolveReady();
    });

    onScopeDispose(() => {
      for (const timer of this.pendingSyncTimers.values()) clearTimeout(timer);
      this.pendingSyncTimers.clear();
      for (const handle of this.handles.values()) handle.abort();
      this.handles.clear();
    });
  }

  private async initSchema(): Promise<void> {
    await this.sqlite.ensureTable(sessionSearchDocsTable);
    await this.sqlite.ensureTable(sessionSearchStateTable);
    await this.sqlite.ensureTable(sessionSearchConfigTable);

    const configRows = await this.sqlite.read<{
      readonly type: SearchMessageType;
      readonly enabled: number;
      readonly max_chars: number;
    }>("SELECT type, enabled, max_chars FROM session_search_config");
    for (const row of configRows) {
      if (SEARCH_MESSAGE_TYPES.includes(row.type)) {
        this.layerConfigs[row.type] = {
          enabled: row.enabled !== 0,
          maxChars: row.max_chars,
        };
      }
    }

    for (const type of SEARCH_MESSAGE_TYPES) {
      await this.sqlite.createVirtualTable(
        ftsTableName(type),
        "fts5(content, content='', contentless_delete=1, detail='none', tokenize='trigram')",
      );
      await this.sqlite.createVirtualTable(
        cjkFtsTableName(type),
        "fts5(grams, content='', contentless_delete=1, detail='none', tokenize='unicode61 remove_diacritics 0')",
      );
    }
  }

  private getLiveMessages(sessionId: SessionId): readonly Message[] {
    return this.runtimes?.scopeOf(sessionId)?.getOptional(Context)?.pending ?? [];
  }

  getConfig(): SessionSearchConfig {
    const resolved = {} as Record<SearchMessageType, { enabled: boolean; maxChars: number }>;
    for (const type of SEARCH_MESSAGE_TYPES) {
      resolved[type] = resolveLayerConfig(type, this.layerConfigs);
    }
    return resolved;
  }

  async updateConfig(
    patch: Partial<Record<SearchMessageType, LayerIndexConfig>>,
  ): Promise<SessionSearchConfig> {
    await this.readyPromise;
    for (const type of SEARCH_MESSAGE_TYPES) {
      const next = patch[type];
      if (!next) continue;
      const merged = resolveLayerConfig(type, { ...this.layerConfigs, [type]: next });
      this.layerConfigs[type] = merged;
      this.sqlite.write(
        "INSERT INTO session_search_config (type, enabled, max_chars) VALUES (?, ?, ?) " +
          "ON CONFLICT(type) DO UPDATE SET enabled = excluded.enabled, max_chars = excluded.max_chars",
        type,
        merged.enabled ? 1 : 0,
        merged.maxChars,
      );
    }
    return this.getConfig();
  }

  async rebuildIndex(): Promise<void> {
    await this.readyPromise;
    for (const type of SEARCH_MESSAGE_TYPES) {
      this.sqlite.write(`DELETE FROM "${ftsTableName(type)}"`);
      this.sqlite.write(`DELETE FROM "${cjkFtsTableName(type)}"`);
    }
    this.sqlite.write("DELETE FROM session_search_docs");
    this.sqlite.write("DELETE FROM session_search_state");
    await this.sqlite.flush();
    await this.syncAll();
  }

  scheduleIndex(sessionId: SessionId): void {
    const existing = this.pendingSyncTimers.get(sessionId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.pendingSyncTimers.delete(sessionId);
      void this.syncSession(sessionId).catch(console.error);
    }, INDEX_DEBOUNCE_MS);
    this.pendingSyncTimers.set(sessionId, timer);
  }

  removeSession(sessionId: SessionId): void {
    const timer = this.pendingSyncTimers.get(sessionId);
    if (timer) clearTimeout(timer);
    this.pendingSyncTimers.delete(sessionId);

    this.sqlite.write("DELETE FROM session_search_state WHERE session_id = ?", sessionId);
    const task = this.reconcileRemovedSession(sessionId)
      .catch(console.error)
      .finally(() => {
        if (this.inflightSyncs.get(`remove:${sessionId}`) === task) {
          this.inflightSyncs.delete(`remove:${sessionId}`);
        }
      });
    this.inflightSyncs.set(`remove:${sessionId}`, task);
  }

  async syncSession(sessionId: SessionId): Promise<void> {
    await this.readyPromise;
    await this.runSyncSession(sessionId);
  }

  private async runSyncSession(sessionId: SessionId, signal?: AbortSignal): Promise<void> {
    throwIfAborted(signal);
    const inflight = this.inflightSyncs.get(sessionId);
    if (inflight) {
      await inflight;
      return;
    }
    const task = this.doSyncSession(sessionId, signal).finally(() => {
      if (this.inflightSyncs.get(sessionId) === task) {
        this.inflightSyncs.delete(sessionId);
      }
    });
    this.inflightSyncs.set(sessionId, task);
    await task;
  }

  async syncAll(options?: {
    readonly batchSize?: number;
    readonly signal?: AbortSignal;
  }): Promise<void> {
    await this.readyPromise;
    await Promise.all([...this.inflightSyncs.values()]);
    if (!(await this.hasTreeTables())) return;
    const batchSize = Math.max(1, options?.batchSize ?? 16);

    const branches = await this.sqlite.read<TreeBranchRow>(
      `SELECT b.id, b.head_node_id
       FROM tree_branches b
       LEFT JOIN tree_nodes n ON n.id = b.head_node_id
       ORDER BY COALESCE(n.created_at, 0) DESC`,
    );
    const states = await this.sqlite.read<SearchStateRow>(
      "SELECT session_id, indexed_head_id FROM session_search_state",
    );
    const stateMap = new Map(states.map((row) => [row.session_id, row.indexed_head_id]));

    let processed = 0;
    for (const branch of branches) {
      throwIfAborted(options?.signal);
      const sessionId = brand<SessionId>(branch.id.startsWith("session:") ? branch.id.slice(8) : branch.id);
      if (branch.head_node_id !== (stateMap.get(sessionId) ?? null)) {
        await this.runSyncSession(sessionId, options?.signal);
        if (++processed % batchSize === 0) await yieldToEventLoop();
      }
    }
  }

  async *searchSessions(options: SearchSessionsOptions): AsyncIterable<SearchSessionsEvent> {
    await this.readyPromise;
    const handle = this.createHandle(options);
    try {
      yield* handle.streamNextPage({ limit: options.limit, signal: options.signal });
    } finally {
      handle.abort();
      const key = makeHandleKey(options);
      if (this.handles.get(key) === handle) this.handles.delete(key);
    }
  }

  async searchSessionsPage(
    options: SearchSessionsOptions & { readonly cursor?: SearchCursor },
  ): Promise<SearchSessionsPage> {
    await this.readyPromise;
    const key = makeHandleKey(options);
    let handle = this.handles.get(key);
    if (!handle || (options.cursor && handle.generation !== options.cursor.generation)) {
      handle = this.createHandle(options);
      if (options.cursor) await handle.seekTo(options.cursor, options.signal);
    }
    return handle.nextPage({ limit: options.limit, signal: options.signal });
  }

  async searchSessionHits(options: SearchSessionHitsOptions): Promise<SearchSessionHitsPage> {
    await this.readyPromise;
    throwIfAborted(options.signal);

    const query = options.query.trim();
    if (!query) return { hits: [], nextCursor: null, hasMore: false };

    const limit = Math.max(1, Math.min(options.limit ?? 20, 200));
    const direction = options.direction ?? "desc";
    const matchOptions: SearchMatchOptions = {
      matchCase: options.matchCase,
      wholeWord: options.wholeWord,
      regex: options.regex,
    };
    const allowedLayers = new Set(resolveEffectiveLayers(options.layers, options.excludeLayers));
    const hits: SearchHit[] = [];

    const liveMessages = this.getLiveMessages(options.sessionId);
    if (liveMessages.length > 0 && direction === "desc") {
      const liveDocs = extractDocsFromMessages(
        liveMessages,
        Date.now(),
        this.layerConfigs,
      );
      const liveHits = matchExtractedDocs(liveDocs, {
        sessionId: options.sessionId,
        query,
        matchOptions,
        now: Date.now(),
        source: "live",
        batchIndex: -1,
        seqForDoc: (_, i) => Number.MAX_SAFE_INTEGER - (liveDocs.length - i),
        filterType: (t) => allowedLayers.has(t),
      });
      hits.push(
        ...liveHits.reverse().filter((hit) => options.cursor === undefined || hit.seq < options.cursor),
      );
      if (hits.length > limit) {
        const pageHits = hits.slice(0, limit);
        return { hits: pageHits, nextCursor: pageHits[pageHits.length - 1]!.seq, hasMore: true };
      }
    }

    const chain = await this.readSessionNodeChain(options.sessionId);
    const orderedNodes = direction === "desc" ? [...chain].reverse() : chain;

    for (const node of orderedNodes) {
      throwIfAborted(options.signal);
      let messages: Message[];
      try {
        messages = deserializeTreeNodeMessages(node.value);
      } catch {
        continue;
      }
      const docs = extractDocsFromMessages(messages, node.created_at, this.layerConfigs);
      const orderedDocs = direction === "desc" ? [...docs].reverse() : docs;

      for (const hit of matchExtractedDocs(orderedDocs, {
        sessionId: options.sessionId,
        query,
        matchOptions,
        now: node.created_at,
        source: "persisted",
        batchIndex: node.idx,
        seqForDoc: (doc) => node.idx * 10_000 + doc.msgIndex,
        filterType: (t) => allowedLayers.has(t),
      })) {
        if (options.cursor !== undefined) {
          if (direction === "desc" && hit.seq >= options.cursor) continue;
          if (direction === "asc" && hit.seq <= options.cursor) continue;
        }
        hits.push(hit);
        if (hits.length > limit) {
          const pageHits = hits.slice(0, limit);
          return {
            hits: pageHits,
            nextCursor: pageHits[pageHits.length - 1]!.seq,
            hasMore: true,
          };
        }
      }
    }

    return { hits: hits.slice(0, limit), nextCursor: null, hasMore: false };
  }

  private createHandle(options: SearchSessionsOptions): SearchHandle {
    this.pruneHandles();
    const activeLayers = resolveEffectiveLayers(options.layers, options.excludeLayers);
    const handle = new SearchHandle(
      ++this.nextHandleGeneration,
      options.limit ?? 20,
      activeLayers,
      (layer, seen, signal) => this.evaluateLayer(options, layer, seen, signal),
    );
    const key = makeHandleKey(options);
    this.handles.set(key, handle);
    this.pruneHandles();
    return handle;
  }

  private pruneHandles(): void {
    const now = Date.now();
    for (const [key, handle] of this.handles) {
      if (now - handle.lastUsedAt > SEARCH_HANDLE_TTL_MS) {
        handle.abort();
        this.handles.delete(key);
      }
    }
    while (this.handles.size > MAX_SEARCH_HANDLES) {
      let oldestKey: string | undefined;
      let oldestTime = Infinity;
      for (const [key, handle] of this.handles) {
        if (handle.lastUsedAt < oldestTime) {
          oldestTime = handle.lastUsedAt;
          oldestKey = key;
        }
      }
      if (!oldestKey) break;
      this.handles.get(oldestKey)?.abort();
      this.handles.delete(oldestKey);
    }
  }

  private async hasTreeTables(): Promise<boolean> {
    const rows = await this.sqlite.read<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('tree_branches', 'tree_nodes')",
    );
    return rows.length === 2;
  }

  private async findBranchForSession(sessionId: SessionId): Promise<TreeBranchRow | undefined> {
    if (!(await this.hasTreeTables())) return undefined;
    const rows = await this.sqlite.read<TreeBranchRow>(
      "SELECT id, head_node_id FROM tree_branches WHERE id IN (?, ?)",
      `session:${sessionId}`,
      sessionId,
    );
    return rows.find((r) => r.id === `session:${sessionId}`) ?? rows[0];
  }

  private async readSessionNodeChain(sessionId: SessionId): Promise<TreeNodeRow[]> {
    const branch = await this.findBranchForSession(sessionId);
    if (!branch?.head_node_id) return [];
    return this.sqlite.read<TreeNodeRow>(
      `WITH RECURSIVE chain(id, parent_id, idx, value, created_at) AS (
        SELECT id, parent_id, idx, value, created_at FROM tree_nodes WHERE id = ?
        UNION ALL
        SELECT n.id, n.parent_id, n.idx, n.value, n.created_at
        FROM tree_nodes n JOIN chain ON n.id = chain.parent_id
      )
      SELECT id, parent_id, idx, value, created_at FROM chain ORDER BY idx ASC`,
      branch.head_node_id,
    );
  }

  private async reconcileRemovedSession(sessionId: SessionId): Promise<void> {
    await this.readyPromise;
    const docs = await this.sqlite.read<{ id: number; node_id: string; type: SearchMessageType }>(
      "SELECT id, node_id, type FROM session_search_docs WHERE session_id = ?",
      sessionId,
    );
    if (docs.length === 0) return;

    const reassigned = new Map<string, SessionId>();
    if (await this.hasTreeTables()) {
      const branches = await this.sqlite.read<TreeBranchRow>(
        "SELECT id, head_node_id FROM tree_branches WHERE head_node_id IS NOT NULL",
      );
      const remaining: TreeBranchRow[] = [];
      for (const b of branches) {
        const sid = brand<SessionId>(b.id.startsWith("session:") ? b.id.slice(8) : b.id);
        if (sid !== sessionId && (!this.sessions || (await this.sessions.exists(sid)))) {
          remaining.push(b);
        }
      }

      const nodeIdSet = new Set(docs.map((d) => d.node_id));
      for (const branch of remaining) {
        if (reassigned.size === nodeIdSet.size) break;
        const sid = brand<SessionId>(branch.id.startsWith("session:") ? branch.id.slice(8) : branch.id);
        const rows = await this.sqlite.read<{ id: string }>(
          `WITH RECURSIVE walk(id, parent_id) AS (
            SELECT id, parent_id FROM tree_nodes WHERE id = ?
            UNION ALL
            SELECT n.id, n.parent_id FROM tree_nodes n JOIN walk ON n.id = walk.parent_id
          )
          SELECT id FROM walk`,
          branch.head_node_id,
        );
        for (const row of rows) {
          if (nodeIdSet.has(row.id) && !reassigned.has(row.id)) {
            reassigned.set(row.id, sid);
          }
        }
      }
    }

    for (const [nodeId, newOwner] of reassigned) {
      this.sqlite.write(
        "UPDATE session_search_docs SET session_id = ? WHERE session_id = ? AND node_id = ?",
        newOwner,
        sessionId,
        nodeId,
      );
    }

    for (const doc of docs) {
      if (reassigned.has(doc.node_id)) continue;
      this.sqlite.write(`DELETE FROM "${ftsTableName(doc.type)}" WHERE rowid = ?`, doc.id);
      this.sqlite.write(`DELETE FROM "${cjkFtsTableName(doc.type)}" WHERE rowid = ?`, doc.id);
      this.sqlite.write("DELETE FROM session_search_docs WHERE id = ?", doc.id);
    }
  }

  private writeDocAndFts(
    sessionId: SessionId,
    node: TreeNodeRow,
    doc: ExtractedDoc,
    surface: "current" | "archived_branch",
  ): void {
    this.sqlite.write(
      "INSERT INTO session_search_docs (node_id, session_id, seq, batch_index, msg_index, message_id, type, timestamp, surface, text_preview, tool_name, file_path, is_error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      node.id,
      sessionId,
      node.idx * 10_000 + doc.msgIndex,
      node.idx,
      doc.msgIndex,
      doc.messageId,
      doc.type,
      doc.timestamp,
      surface,
      encodeStoredText(doc.text),
      doc.toolName ?? null,
      doc.filePath ?? null,
      doc.isError ? 1 : 0,
    );
    this.sqlite.write(
      `INSERT INTO "${ftsTableName(doc.type)}" (rowid, content) VALUES (last_insert_rowid(), ?)`,
      doc.text,
    );
    const cjkGrams = extractCjkGrams(doc.text);
    if (cjkGrams) {
      this.sqlite.write(
        `INSERT INTO "${cjkFtsTableName(doc.type)}" (rowid, grams) VALUES (last_insert_rowid(), ?)`,
        cjkGrams,
      );
    }
  }

  private async indexBranchNodes(
    sessionId: SessionId,
    nodes: readonly TreeNodeRow[],
    existingNodeIds: ReadonlySet<string>,
    surface: "current" | "archived_branch",
    signal?: AbortSignal,
  ): Promise<void> {
    let sliceStart = performance.now();
    let wroteInSlice = false;
    for (const node of nodes) {
      throwIfAborted(signal);
      if (existingNodeIds.has(node.id)) continue;
      let messages: Message[];
      try {
        messages = deserializeTreeNodeMessages(node.value);
      } catch {
        continue;
      }
      for (const doc of extractDocsFromMessages(messages, node.created_at, this.layerConfigs)) {
        this.writeDocAndFts(sessionId, node, doc, surface);
        wroteInSlice = true;
      }
      if (wroteInSlice && performance.now() - sliceStart >= INDEX_SLICE_MS) {
        await this.sqlite.flush();
        await yieldToEventLoop();
        throwIfAborted(signal);
        sliceStart = performance.now();
        wroteInSlice = false;
      }
    }
  }

  private async doSyncSession(sessionId: SessionId, signal?: AbortSignal): Promise<void> {
    throwIfAborted(signal);
    const branch = await this.findBranchForSession(sessionId);
    if (!branch?.head_node_id) {
      this.removeSession(sessionId);
      return;
    }

    const [stateRow] = await this.sqlite.read<SearchStateRow>(
      "SELECT session_id, indexed_head_id FROM session_search_state WHERE session_id = ?",
      sessionId,
    );
    const indexedHeadId = stateRow?.indexed_head_id ?? null;
    if (indexedHeadId === branch.head_node_id) return;

    const tail: TreeNodeRow[] = branch.head_node_id
      ? await this.sqlite.read<TreeNodeRow>(
          `WITH RECURSIVE walk(id, parent_id, idx, value, created_at, depth) AS (
             SELECT id, parent_id, idx, value, created_at, 0
             FROM tree_nodes
             WHERE id = ?
             UNION ALL
             SELECT n.id, n.parent_id, n.idx, n.value, n.created_at, w.depth + 1
             FROM tree_nodes n
             JOIN walk w ON n.id = w.parent_id
             WHERE w.parent_id IS NOT NULL AND (? IS NULL OR w.parent_id <> ?)
           )
           SELECT id, parent_id, idx, value, created_at FROM walk ORDER BY depth ASC`,
          branch.head_node_id,
          indexedHeadId,
          indexedHeadId,
        )
      : [];
    const reachedIndexedHead =
      indexedHeadId !== null && tail.length > 0 && tail[tail.length - 1]!.parent_id === indexedHeadId;

    const needsRebuild = indexedHeadId !== null && !reachedIndexedHead;
    if (needsRebuild) {
      for (const type of SEARCH_MESSAGE_TYPES) {
        this.sqlite.write(
          `DELETE FROM "${ftsTableName(type)}" WHERE rowid IN (SELECT id FROM session_search_docs WHERE session_id = ? AND type = ?)`,
          sessionId,
          type,
        );
        this.sqlite.write(
          `DELETE FROM "${cjkFtsTableName(type)}" WHERE rowid IN (SELECT id FROM session_search_docs WHERE session_id = ? AND type = ?)`,
          sessionId,
          type,
        );
      }
      this.sqlite.write("DELETE FROM session_search_docs WHERE session_id = ?", sessionId);
    }

    tail.reverse();
    if (tail.length > 0) {
      const nodeIds = tail.map((n) => n.id);
      const placeholders = nodeIds.map(() => "?").join(", ");
      const existingRows = needsRebuild
        ? []
        : await this.sqlite.read<{ node_id: string }>(
            `SELECT DISTINCT node_id FROM session_search_docs WHERE node_id IN (${placeholders})`,
            ...nodeIds,
          );
      const existingNodeIds = new Set(existingRows.map((r) => r.node_id));
      await this.indexBranchNodes(sessionId, tail, existingNodeIds, "current", signal);
    }

    const archivedBranches = await this.sqlite.read<TreeBranchRow>(
      "SELECT id, head_node_id FROM tree_branches WHERE (id LIKE ? OR id LIKE ?) AND id != ? AND head_node_id IS NOT NULL",
      `session:${sessionId}:%`,
      `${sessionId}:%`,
      branch.id,
    );
    for (const arch of archivedBranches) {
      throwIfAborted(signal);
      if (!arch.head_node_id) continue;
      const archNodes = await this.sqlite.read<TreeNodeRow>(
        `WITH RECURSIVE chain(id, parent_id, idx, value, created_at) AS (
          SELECT id, parent_id, idx, value, created_at FROM tree_nodes WHERE id = ?
          UNION ALL
          SELECT n.id, n.parent_id, n.idx, n.value, n.created_at
          FROM tree_nodes n JOIN chain ON n.id = chain.parent_id
        )
        SELECT id, parent_id, idx, value, created_at FROM chain ORDER BY idx ASC`,
        arch.head_node_id,
      );
      if (archNodes.length === 0) continue;
      const archIds = archNodes.map((n) => n.id);
      const archPlaceholders = archIds.map(() => "?").join(", ");
      const existingArch = await this.sqlite.read<{ node_id: string }>(
        `SELECT DISTINCT node_id FROM session_search_docs WHERE node_id IN (${archPlaceholders})`,
        ...archIds,
      );
      const existingArchSet = new Set(existingArch.map((r) => r.node_id));
      await this.indexBranchNodes(sessionId, archNodes, existingArchSet, "archived_branch", signal);
    }

    this.sqlite.write(
      "INSERT INTO session_search_state (session_id, indexed_head_id, updated_at) VALUES (?, ?, ?) " +
        "ON CONFLICT(session_id) DO UPDATE SET indexed_head_id = excluded.indexed_head_id, updated_at = excluded.updated_at",
      sessionId,
      branch.head_node_id,
      Date.now(),
    );
  }

  async listKnownSessionIds(): Promise<readonly SessionId[]> {
    const hasSessions =
      (
        await this.sqlite.read<{ name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sessions'",
        )
      ).length > 0;
    if (!hasSessions) return [];
    const rows = await this.sqlite.read<{ readonly id: string }>("SELECT id FROM sessions");
    return rows.map((row) => brand<SessionId>(row.id));
  }

  private async resolveAllowedSessions(scope?: SearchScope): Promise<Map<SessionId, SearchSessionInfo>> {
    const ids = await this.listKnownSessionIds();
    if (ids.length === 0) return new Map();
    if (this.digestStore) {
      await this.digestStore.loadMany(ids);
    }
    const summaries = ids
      .map((id) => readSearchSessionInfo(id, this.digestStore, this.drafts))
      .filter((s) => !s.draft);

    let workspaceFilterIds: Set<WorkspaceId> | undefined;
    if (scope?.workspaceIds && scope.workspaceIds.length > 0) {
      workspaceFilterIds = new Set(scope.workspaceIds);
    } else if (scope?.workspaceId) {
      workspaceFilterIds = new Set([scope.workspaceId]);
    } else if (scope?.cwd && this.workspaces) {
      const normCwd = scope.cwd.replace(/\/+$/, "");
      workspaceFilterIds = new Set(
        this.workspaces.items
          .filter((ws) =>
            workspaceFolders(ws).some((f) => {
              if (f.executorId !== undefined || (this.identity && f.harnessId !== this.identity.id)) {
                return false;
              }
              const norm = f.path.replace(/\/+$/, "");
              return normCwd === norm || normCwd.startsWith(`${norm}/`);
            }),
          )
          .map((ws) => ws.id),
      );
    }

    const sessionIdFilter = scope?.sessionIds ? new Set(scope.sessionIds) : undefined;
    const excludeSessionIdFilter = scope?.excludeSessionIds
      ? new Set(scope.excludeSessionIds)
      : undefined;
    const originsFilter = scope?.origins ? new Set(scope.origins) : undefined;
    const excludeOriginsFilter = scope?.excludeOrigins ? new Set(scope.excludeOrigins) : undefined;

    const allowed = new Map<SessionId, SearchSessionInfo>();
    for (const summary of summaries) {
      if (sessionIdFilter && !sessionIdFilter.has(summary.id)) continue;
      if (excludeSessionIdFilter && excludeSessionIdFilter.has(summary.id)) continue;
      if (workspaceFilterIds && !workspaceFilterIds.has(summary.workspaceId)) continue;
      if (scope?.includeSubSessions === false && summary.parentId !== undefined) continue;
      const origin = summary.origin;
      if (originsFilter && (!origin || !originsFilter.has(origin))) continue;
      if (excludeOriginsFilter && origin && excludeOriginsFilter.has(origin)) continue;
      allowed.set(summary.id, summary);
    }
    return allowed;
  }

  private async evaluateLayer(
    options: SearchSessionsOptions,
    layer: SearchLayer,
    seenSessionIds: Set<SessionId>,
    signal: AbortSignal,
  ): Promise<SessionSearchMatch[]> {
    throwIfAborted(signal);
    const query = options.query.trim();
    if (!query) return [];

    const allowedSessions = await this.resolveAllowedSessions(options.scope);
    if (allowedSessions.size === 0) return [];

    const now = Date.now();
    const maxHitsPerSession = Math.max(1, options.maxHitsPerSession ?? 1);
    const matchOptions: SearchMatchOptions = {
      matchCase: options.matchCase,
      wholeWord: options.wholeWord,
      regex: options.regex,
    };

    if (layer === "title") {
      if (options.scope?.errorsOnly || options.scope?.toolNames?.length || options.scope?.filePaths?.length) {
        return [];
      }
      const matches: SessionSearchMatch[] = [];
      for (const [sessionId, summary] of allowedSessions) {
        if (seenSessionIds.has(sessionId) || !summary.title) continue;
        if (options.scope?.after !== undefined && summary.updatedAt < options.scope.after) continue;
        if (options.scope?.before !== undefined && summary.updatedAt > options.scope.before) continue;
        const matched = matchTitle(summary.title, query, matchOptions);
        if (!matched) continue;
        const score = computeSearchScore(matched.quality, summary.updatedAt, now, options.sort);
        const snippetData = extractSnippet(summary.title, matched.matchRanges);
        matches.push(
          toSessionSearchMatch(
            summary,
            "title",
            [
              {
                sessionId,
                layer: "title",
                seq: -1,
                batchIndex: -1,
                messageId: brand<MessageId>(sessionId),
                timestamp: summary.updatedAt,
                snippet: snippetData.snippet,
                matchRanges: snippetData.matchRanges,
                score,
                source: "persisted",
              },
            ],
            1,
          ),
        );
      }
      return matches.sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt);
    }

    const contextLimit = Math.max(0, Math.min(options.contextLimit ?? 0, 6));
    const scopedIds = options.scope?.sessionIds;

    const runMessageLayer = async (mode: "and" | "or"): Promise<SessionSearchMatch[]> => {
      if (scopedIds && scopedIds.length <= SMALL_SCOPE_THRESHOLD) {
        return this.evaluateSmallScopeMessageLayer(
          query,
          layer,
          allowedSessions,
          seenSessionIds,
          now,
          maxHitsPerSession,
          options.scope,
          matchOptions,
          options.sort,
          mode,
          signal,
        );
      }
      return this.evaluateGlobalMessageLayer(
        query,
        layer,
        allowedSessions,
        seenSessionIds,
        now,
        maxHitsPerSession,
        options.scope,
        matchOptions,
        options.sort,
        mode,
        signal,
      );
    };

    let results = await runMessageLayer("and");
    if (results.length === 0 && options.fallback === "or" && !matchOptions.regex) {
      const parsed = parseSearchQuery(query);
      if (!parsed.isBoolean && parsed.branches.length === 1 && parsed.branches[0]!.positive.length > 1) {
        results = await runMessageLayer("or");
      }
    }

    if (contextLimit > 0 && results.length > 0) {
      results = await this.attachContextToMatches(results, contextLimit, options.scope?.surface ?? "current");
    }

    return results;
  }

  private async attachContextToMatches(
    matches: SessionSearchMatch[],
    contextLimit: number,
    surface: "current" | "all",
  ): Promise<SessionSearchMatch[]> {
    const beforeCount = Math.ceil(contextLimit / 2);
    const afterCount = Math.floor(contextLimit / 2);
    return Promise.all(
      matches.map(async (match) => {
        const enrichedHits = await Promise.all(
          match.topHits.map(async (hit) => {
            if (hit.source === "live" || hit.layer === "title") return hit;
            const ctx = await this.getMessageContext({
              sessionId: hit.sessionId,
              seq: hit.seq,
              beforeCount,
              afterCount,
              surface,
            });
            const neighbors = ctx.messages.filter((m) => m.seq !== hit.seq);
            return neighbors.length > 0 ? { ...hit, context: neighbors } : hit;
          }),
        );
        return { ...match, topHits: enrichedHits };
      }),
    );
  }

  private async evaluateSmallScopeMessageLayer(
    query: string,
    type: SearchMessageType,
    allowedSessions: Map<SessionId, SearchSessionInfo>,
    seenSessionIds: Set<SessionId>,
    now: number,
    maxHitsPerSession: number,
    scope: SearchScope | undefined,
    matchOptions: SearchMatchOptions,
    sort: SearchSort | undefined,
    mode: "and" | "or",
    signal: AbortSignal,
  ): Promise<SessionSearchMatch[]> {
    const results: SessionSearchMatch[] = [];
    const filterType = (t: SearchMessageType) => t === type;

    for (const [sessionId, summary] of allowedSessions) {
      throwIfAborted(signal);
      if (seenSessionIds.has(sessionId)) continue;

      const hits: SearchHit[] = [];
      const liveMessages = this.getLiveMessages(sessionId);
      if (liveMessages.length > 0) {
        const liveDocs = extractDocsFromMessages(liveMessages, now, this.layerConfigs);
        hits.push(
          ...matchExtractedDocs(liveDocs, {
            sessionId,
            query,
            matchOptions,
            now,
            sort,
            scope,
            mode,
            source: "live",
            batchIndex: -1,
            seqForDoc: () => Number.MAX_SAFE_INTEGER,
            filterType,
          }),
        );
      }

      for (const node of await this.readSessionNodeChain(sessionId)) {
        throwIfAborted(signal);
        let messages: Message[];
        try {
          messages = deserializeTreeNodeMessages(node.value);
        } catch {
          continue;
        }
        const docs = extractDocsFromMessages(messages, node.created_at, this.layerConfigs);
        hits.push(
          ...matchExtractedDocs(docs, {
            sessionId,
            query,
            matchOptions,
            now,
            sort,
            scope,
            mode,
            source: "persisted",
            batchIndex: node.idx,
            seqForDoc: (doc) => node.idx * 10_000 + doc.msgIndex,
            filterType,
          }),
        );
      }

      if (hits.length > 0) {
        results.push(toSessionSearchMatch(summary, type, hits, maxHitsPerSession));
      }
    }

    return results.sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt);
  }

  private async evaluateGlobalMessageLayer(
    query: string,
    type: SearchMessageType,
    allowedSessions: Map<SessionId, SearchSessionInfo>,
    seenSessionIds: Set<SessionId>,
    now: number,
    maxHitsPerSession: number,
    scope: SearchScope | undefined,
    matchOptions: SearchMatchOptions,
    sort: SearchSort | undefined,
    mode: "and" | "or",
    signal: AbortSignal,
  ): Promise<SessionSearchMatch[]> {
    const hitsBySession = new Map<SessionId, SearchHit[]>();
    const addHit = (sessionId: SessionId, hit: SearchHit) => {
      if (seenSessionIds.has(sessionId) || !allowedSessions.has(sessionId)) return;
      let list = hitsBySession.get(sessionId);
      if (!list) {
        if (hitsBySession.size >= MAX_CANDIDATES_PER_LAYER) return;
        list = [];
        hitsBySession.set(sessionId, list);
      }
      list.push(hit);
    };

    for (const sessionId of allowedSessions.keys()) {
      if (seenSessionIds.has(sessionId)) continue;
      const liveMessages = this.getLiveMessages(sessionId);
      if (liveMessages.length === 0) continue;
      const docs = extractDocsFromMessages(liveMessages, now, this.layerConfigs);
      for (const hit of matchExtractedDocs(docs, {
        sessionId,
        query,
        matchOptions,
        now,
        sort,
        scope,
        mode,
        source: "live",
        batchIndex: -1,
        seqForDoc: () => Number.MAX_SAFE_INTEGER,
        filterType: (t) => t === type,
      })) {
        addHit(sessionId, hit);
      }
    }

    throwIfAborted(signal);

    const surface = scope?.surface ?? "current";
    const filterClauses: string[] = [];
    const filterParams: (string | number)[] = [];
    if (surface === "current") {
      filterClauses.push("d.surface = 'current'");
    }
    if (scope?.after !== undefined) {
      filterClauses.push("d.timestamp >= ?");
      filterParams.push(scope.after);
    }
    if (scope?.before !== undefined) {
      filterClauses.push("d.timestamp <= ?");
      filterParams.push(scope.before);
    }
    if (scope?.errorsOnly) {
      filterClauses.push("d.is_error = 1");
    }
    if (scope?.toolNames && scope.toolNames.length > 0) {
      filterClauses.push(
        `d.tool_name IS NOT NULL AND d.tool_name IN (${scope.toolNames.map(() => "?").join(", ")})`,
      );
      filterParams.push(...scope.toolNames);
    }
    const extraWhere = filterClauses.length > 0 ? `AND ${filterClauses.join(" AND ")}` : "";

    const ftsQuery = buildFtsMatchQuery(query, { mode, regex: Boolean(matchOptions.regex) });
    const cjkQuery = ftsQuery === null && !matchOptions.regex
      ? buildCjkMatchQuery(query, { mode })
      : null;
    let candidateRows: SearchDocRow[] = [];
    if (ftsQuery) {
      candidateRows = await this.sqlite.read<SearchDocRow>(
        `SELECT d.* FROM session_search_docs d
         JOIN "${ftsTableName(type)}" f ON f.rowid = d.id
         WHERE "${ftsTableName(type)}" MATCH ? ${extraWhere}
         ORDER BY d.timestamp DESC
         LIMIT ?`,
        ftsQuery,
        ...filterParams,
        MAX_DOCS_PER_LAYER,
      );
    } else if (cjkQuery) {
      candidateRows = await this.sqlite.read<SearchDocRow>(
        `SELECT d.* FROM session_search_docs d
         JOIN "${cjkFtsTableName(type)}" f ON f.rowid = d.id
         WHERE "${cjkFtsTableName(type)}" MATCH ? ${extraWhere}
         ORDER BY d.timestamp DESC
         LIMIT ?`,
        cjkQuery,
        ...filterParams,
        MAX_DOCS_PER_LAYER,
      );
    } else if (matchOptions.regex) {
      candidateRows = await this.sqlite.read<SearchDocRow>(
        `SELECT d.* FROM session_search_docs d
         WHERE d.type = ? ${extraWhere}
         ORDER BY d.timestamp DESC
         LIMIT ?`,
        type,
        ...filterParams,
        MAX_DOCS_PER_LAYER,
      );
    } else {
      candidateRows = await this.sqlite.read<SearchDocRow>(
        `SELECT d.* FROM session_search_docs d
         WHERE d.type = ? ${extraWhere}
         ORDER BY d.timestamp DESC
         LIMIT ?`,
        type,
        ...filterParams,
        SHORT_QUERY_SCAN_LIMIT,
      );
    }

    throwIfAborted(signal);

    for (const row of candidateRows) {
      throwIfAborted(signal);
      let targetSessionId = brand<SessionId>(row.session_id);
      if (!allowedSessions.has(targetSessionId)) {
        const resolved = await this.resolveForkedSessionOwner(row.node_id, allowedSessions);
        if (!resolved) continue;
        targetSessionId = resolved;
      }
      if (seenSessionIds.has(targetSessionId)) continue;

      if (
        !matchesScopeFilters(
          {
            timestamp: row.timestamp,
            toolName: row.tool_name,
            filePath: row.file_path,
            isError: row.is_error !== 0,
          },
          scope,
        )
      ) {
        continue;
      }

      const text = decodeStoredText(row.text_preview);
      const matched = matchLexical(text, query, { ...matchOptions, mode });
      if (!matched) continue;
      const score = computeSearchScore(matched.quality, row.timestamp, now, sort);
      const snippetData = extractSnippet(text, matched.matchRanges);
      addHit(targetSessionId, {
        sessionId: targetSessionId,
        layer: type,
        seq: row.seq,
        batchIndex: row.batch_index,
        messageId: brand<MessageId>(row.message_id),
        timestamp: row.timestamp,
        snippet: snippetData.snippet,
        matchRanges: snippetData.matchRanges,
        score,
        source: "persisted",
        ...(row.tool_name ? { toolName: row.tool_name } : {}),
        ...(row.file_path ? { filePath: row.file_path } : {}),
        ...(row.is_error ? { isError: true } : {}),
      });
    }

    const matches: SessionSearchMatch[] = [];
    for (const [sessionId, hits] of hitsBySession) {
      const summary = allowedSessions.get(sessionId);
      if (summary) matches.push(toSessionSearchMatch(summary, type, hits, maxHitsPerSession));
    }
    return matches.sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt);
  }

  private async resolveForkedSessionOwner(
    nodeId: string,
    allowedSessions: Map<SessionId, SearchSessionInfo>,
  ): Promise<SessionId | undefined> {
    if (!(await this.hasTreeTables())) return undefined;
    const candidates = [...allowedSessions.values()].sort((a, b) => b.updatedAt - a.updatedAt);
    for (const summary of candidates) {
      const branch = await this.findBranchForSession(summary.id);
      if (!branch?.head_node_id) continue;
      const found = await this.sqlite.read<{ id: string }>(
        `WITH RECURSIVE walk(id, parent_id) AS (
          SELECT id, parent_id FROM tree_nodes WHERE id = ?
          UNION ALL
          SELECT n.id, n.parent_id FROM tree_nodes n JOIN walk ON n.id = walk.parent_id
        )
        SELECT id FROM walk WHERE id = ? LIMIT 1`,
        branch.head_node_id,
        nodeId,
      );
      if (found.length > 0) return summary.id;
    }
    return undefined;
  }

  async getOverview(options?: GetOverviewOptions): Promise<SearchOverviewResult> {
    await this.readyPromise;
    const limit = Math.max(1, Math.min(options?.limit ?? 8, 100));
    const allowed = await this.resolveAllowedSessions(
      options?.excludeSessionIds ? { excludeSessionIds: options.excludeSessionIds } : undefined,
    );

    const workspaceStats = new Map<
      WorkspaceId,
      { sessionCount: number; latestUpdatedAt: number }
    >();
    const allSessions = [...allowed.values()].sort((a, b) => b.updatedAt - a.updatedAt);
    for (const s of allSessions) {
      const stat = workspaceStats.get(s.workspaceId);
      if (stat) {
        stat.sessionCount++;
        if (s.updatedAt > stat.latestUpdatedAt) stat.latestUpdatedAt = s.updatedAt;
      } else {
        workspaceStats.set(s.workspaceId, {
          sessionCount: 1,
          latestUpdatedAt: s.updatedAt,
        });
      }
    }

    const workspaces: OverviewWorkspaceInfo[] = [];
    const localFoldersByWorkspace = new Map<WorkspaceId, readonly string[]>();
    if (this.workspaces) {
      for (const ws of this.workspaces.items) {
        const stat = workspaceStats.get(ws.id);
        const wsFolders = workspaceFolders(ws);
        workspaces.push({
          workspaceId: ws.id,
          name: ws.name,
          folders: wsFolders.map((f) => f.display),
          sessionCount: stat?.sessionCount ?? 0,
          latestUpdatedAt: stat?.latestUpdatedAt ?? 0,
        });
        localFoldersByWorkspace.set(
          ws.id,
          wsFolders
            .filter(
              (f) => f.executorId === undefined && (!this.identity || f.harnessId === this.identity.id),
            )
            .map((f) => f.path),
        );
      }
    } else {
      for (const [wsId, stat] of workspaceStats) {
        workspaces.push({
          workspaceId: wsId,
          name: wsId,
          folders: [],
          sessionCount: stat.sessionCount,
          latestUpdatedAt: stat.latestUpdatedAt,
        });
      }
    }
    workspaces.sort((a, b) => b.latestUpdatedAt - a.latestUpdatedAt);

    let currentWorkspace: OverviewWorkspaceInfo | undefined;
    if (options?.cwd) {
      const normCwd = normalizePathForMatch(options.cwd);
      currentWorkspace = workspaces.find((ws) =>
        (localFoldersByWorkspace.get(ws.workspaceId) ?? []).some((f) => {
          const norm = normalizePathForMatch(f);
          return normCwd === norm || normCwd.startsWith(`${norm}/`);
        }),
      );
    }

    const recentSource = currentWorkspace
      ? allSessions.filter((s) => s.workspaceId === currentWorkspace!.workspaceId)
      : allSessions;
    const recentSessions: OverviewSessionInfo[] = recentSource.slice(0, limit).map((s) => ({
      sessionId: s.id,
      workspaceId: s.workspaceId,
      parentId: s.parentId,
      origin: s.origin,
      title: s.title,
      updatedAt: s.updatedAt,
    }));

    const [docCountRow] = await this.sqlite.read<{ cnt: number }>(
      "SELECT COUNT(*) AS cnt FROM session_search_docs",
    );

    return {
      currentWorkspace,
      workspaces,
      recentSessions,
      totals: {
        workspaces: workspaces.length,
        sessions: allSessions.length,
        indexedDocs: docCountRow?.cnt ?? 0,
      },
    };
  }

  async findSessions(options?: FindSessionsOptions): Promise<FindSessionsPage> {
    await this.readyPromise;
    const limit = Math.max(1, Math.min(options?.limit ?? 50, 200));
    const offset = Math.max(0, options?.cursor ?? 0);
    const allowed = await this.resolveAllowedSessions(options?.scope);

    let list = [...allowed.values()].sort((a, b) => b.updatedAt - a.updatedAt);
    if (options?.scope?.after !== undefined) {
      list = list.filter((s) => s.updatedAt >= options.scope!.after!);
    }
    if (options?.scope?.before !== undefined) {
      list = list.filter((s) => s.updatedAt <= options.scope!.before!);
    }
    const fragment = options?.sessionIdFragment?.trim();
    if (fragment) {
      const exact = list.filter((s) => s.id === fragment);
      list = exact.length > 0 ? exact : list.filter((s) => s.id.includes(fragment));
    }

    const page = list.slice(offset, offset + limit);
    const hasMore = offset + page.length < list.length;
    return {
      items: page.map((s) => ({
        sessionId: s.id,
        workspaceId: s.workspaceId,
        parentId: s.parentId,
        origin: s.origin,
        title: s.title,
        updatedAt: s.updatedAt,
      })),
      nextCursor: hasMore ? offset + page.length : null,
      hasMore,
    };
  }

  async getMessageContext(options: GetMessageContextOptions): Promise<MessageContextResult> {
    await this.readyPromise;
    const beforeCount = Math.max(0, Math.min(options.beforeCount ?? 3, 50));
    const afterCount = Math.max(0, Math.min(options.afterCount ?? 3, 50));
    const surface = options.surface ?? "current";
    const surfaceClause = surface === "current" ? "AND surface = 'current'" : "";
    const types = options.types && options.types.length > 0 ? options.types : undefined;
    const typeClause = types ? `AND type IN (${types.map(() => "?").join(", ")})` : "";
    const typeParams = types ?? [];

    let anchorRow: SearchDocRow | undefined;
    if (options.messageId) {
      const rows = await this.sqlite.read<SearchDocRow>(
        `SELECT * FROM session_search_docs WHERE session_id = ? AND message_id = ? ${surfaceClause} ${typeClause} ORDER BY seq ASC LIMIT 1`,
        options.sessionId,
        options.messageId,
        ...typeParams,
      );
      anchorRow = rows[0];
    } else if (options.seq !== undefined) {
      const rows = await this.sqlite.read<SearchDocRow>(
        `SELECT * FROM session_search_docs WHERE session_id = ? AND seq = ? ${surfaceClause} ${typeClause} LIMIT 1`,
        options.sessionId,
        options.seq,
        ...typeParams,
      );
      anchorRow = rows[0];
    }

    if (!anchorRow) {
      return { anchor: null, messages: [] };
    }

    if (options.relation === "parents") {
      const parentNodes = await this.sqlite.read<{ id: string }>(
        `WITH RECURSIVE walk(id, parent_id, depth) AS (
          SELECT id, parent_id, 0 FROM tree_nodes WHERE id = ?
          UNION ALL
          SELECT n.id, n.parent_id, walk.depth + 1
          FROM tree_nodes n JOIN walk ON n.id = walk.parent_id
          WHERE walk.depth < ?
        )
        SELECT id FROM walk ORDER BY depth DESC`,
        anchorRow.node_id,
        beforeCount,
      );
      const nodeIds = parentNodes.map((n) => n.id);
      if (nodeIds.length === 0) {
        const anchorMsg = toContextMessage(anchorRow);
        return { anchor: anchorMsg, messages: [anchorMsg] };
      }
      const rows = await this.sqlite.read<SearchDocRow>(
        `SELECT * FROM session_search_docs
         WHERE session_id = ? AND node_id IN (${nodeIds.map(() => "?").join(", ")}) AND seq <= ? ${typeClause}
         ORDER BY seq ASC`,
        options.sessionId,
        ...nodeIds,
        anchorRow.seq,
        ...typeParams,
      );
      return {
        anchor: toContextMessage(anchorRow),
        messages: rows.map((r) => toContextMessage(r)),
      };
    }

    const beforeRows =
      beforeCount > 0
        ? await this.sqlite.read<SearchDocRow>(
            `SELECT * FROM session_search_docs
             WHERE session_id = ? AND seq < ? ${surfaceClause} ${typeClause}
             ORDER BY seq DESC
             LIMIT ?`,
            options.sessionId,
            anchorRow.seq,
            ...typeParams,
            beforeCount,
          )
        : [];

    const afterRows =
      afterCount > 0
        ? await this.sqlite.read<SearchDocRow>(
            `SELECT * FROM session_search_docs
             WHERE session_id = ? AND seq > ? ${surfaceClause} ${typeClause}
             ORDER BY seq ASC
             LIMIT ?`,
            options.sessionId,
            anchorRow.seq,
            ...typeParams,
            afterCount,
          )
        : [];

    const combined = [...beforeRows.reverse(), anchorRow, ...afterRows];
    return {
      anchor: toContextMessage(anchorRow),
      messages: combined.map((r) => toContextMessage(r)),
    };
  }

  async getSessionMessages(options: GetSessionMessagesOptions): Promise<SessionMessagesPage> {
    await this.readyPromise;
    const limit = Math.max(1, Math.min(options.limit ?? 50, 500));
    const direction = options.direction ?? "asc";
    const surface = options.surface ?? "current";
    const clauses: string[] = ["session_id = ?"];
    const params: (string | number)[] = [options.sessionId];

    if (surface === "current") {
      clauses.push("surface = 'current'");
    }
    if (options.after !== undefined) {
      clauses.push("timestamp >= ?");
      params.push(options.after);
    }
    if (options.before !== undefined) {
      clauses.push("timestamp <= ?");
      params.push(options.before);
    }
    if (options.types && options.types.length > 0) {
      clauses.push(`type IN (${options.types.map(() => "?").join(", ")})`);
      params.push(...options.types);
    }
    if (options.cursor !== undefined) {
      clauses.push(direction === "desc" ? "seq < ?" : "seq > ?");
      params.push(options.cursor);
    }

    const rows = await this.sqlite.read<SearchDocRow>(
      `SELECT * FROM session_search_docs
       WHERE ${clauses.join(" AND ")}
       ORDER BY seq ${direction === "desc" ? "DESC" : "ASC"}
       LIMIT ?`,
      ...params,
      limit + 1,
    );

    const hasMore = rows.length > limit;
    const pageRows = rows.slice(0, limit);
    return {
      messages: pageRows.map((r) => toContextMessage(r)),
      nextCursor: hasMore ? pageRows[pageRows.length - 1]!.seq : null,
      hasMore,
    };
  }

  async getRawMessage(options: GetRawMessageOptions): Promise<RawMessageResult | null> {
    await this.readyPromise;
    const offset = Math.max(0, options.offset ?? 0);
    const limit = Math.max(1, Math.min(options.limit ?? 10_000, 100_000));

    let fullText: string | undefined;
    for (const msg of this.getLiveMessages(options.sessionId)) {
      if (msg.id === options.messageId && isSearchableMessage(msg)) {
        fullText = extractFullMessageText(msg);
        break;
      }
    }

    if (fullText === undefined) {
      const docRows = await this.sqlite.read<{ node_id: string }>(
        "SELECT node_id FROM session_search_docs WHERE session_id = ? AND message_id = ? LIMIT 1",
        options.sessionId,
        options.messageId,
      );
      if (docRows.length > 0 && (await this.hasTreeTables())) {
        const nodeRows = await this.sqlite.read<TreeNodeRow>(
          "SELECT id, parent_id, idx, value, created_at FROM tree_nodes WHERE id = ? LIMIT 1",
          docRows[0]!.node_id,
        );
        if (nodeRows[0]) {
          try {
            const messages = deserializeTreeNodeMessages(nodeRows[0].value);
            const target = messages.find((m) => m.id === options.messageId);
            if (target) {
              fullText = extractFullMessageText(target);
            }
          } catch {}
        }
      }
    }

    if (fullText === undefined) return null;
    const slice = fullText.slice(offset, offset + limit);
    return {
      messageId: options.messageId,
      sessionId: options.sessionId,
      text: slice,
      totalLength: fullText.length,
      offset,
      limit,
      hasMore: offset + slice.length < fullText.length,
    };
  }

  async getFileHistory(options: GetFileHistoryOptions): Promise<FileHistoryPage> {
    await this.readyPromise;
    const limit = Math.max(1, Math.min(options.limit ?? 100, 200));
    const offset = Math.max(0, options.cursor ?? 0);
    const allowed = await this.resolveAllowedSessions(options.scope);
    if (allowed.size === 0) return { items: [], nextCursor: null, hasMore: false };

    const normTarget = normalizePathForMatch(options.filePath);
    if (!normTarget) return { items: [], nextCursor: null, hasMore: false };

    const clauses: string[] = ["type IN ('tool_call', 'tool_result')", "file_path IS NOT NULL"];
    const params: (string | number)[] = [];
    if ((options.scope?.surface ?? "current") === "current") {
      clauses.push("surface = 'current'");
    }
    if (options.scope?.after !== undefined) {
      clauses.push("timestamp >= ?");
      params.push(options.scope.after);
    }
    if (options.scope?.before !== undefined) {
      clauses.push("timestamp <= ?");
      params.push(options.scope.before);
    }
    if (options.scope?.toolNames && options.scope.toolNames.length > 0) {
      clauses.push(
        `tool_name IS NOT NULL AND tool_name IN (${options.scope.toolNames.map(() => "?").join(", ")})`,
      );
      params.push(...options.scope.toolNames);
    }

    const rows = await this.sqlite.read<SearchDocRow>(
      `SELECT * FROM session_search_docs
       WHERE ${clauses.join(" AND ")}
       ORDER BY timestamp ASC, seq ASC`,
      ...params,
    );

    const matched: FileHistoryHit[] = [];
    for (const row of rows) {
      const summary = allowed.get(brand<SessionId>(row.session_id));
      if (!summary) continue;
      if (!matchesFilePathFilter(row.file_path, [normTarget])) continue;
      matched.push({
        sessionId: summary.id,
        sessionTitle: summary.title,
        workspaceId: summary.workspaceId,
        messageId: brand<MessageId>(row.message_id),
        seq: row.seq,
        timestamp: row.timestamp,
        layer: row.type as "tool_call" | "tool_result",
        ...(row.tool_name ? { toolName: row.tool_name } : {}),
        filePath: row.file_path!,
        ...(row.is_error ? { isError: true } : {}),
        snippet: truncateSnippet(row.text_preview),
      });
    }

    const page = matched.slice(offset, offset + limit);
    const hasMore = offset + page.length < matched.length;
    return {
      items: page,
      nextCursor: hasMore ? offset + page.length : null,
      hasMore,
    };
  }

  async getFailures(options?: GetFailuresOptions): Promise<FailuresPage> {
    await this.readyPromise;
    const limit = Math.max(1, Math.min(options?.limit ?? 50, 200));
    const offset = Math.max(0, options?.cursor ?? 0);
    const includeNextCount = Math.max(0, Math.min(options?.includeNextCount ?? 3, 10));
    const allowed = await this.resolveAllowedSessions(options?.scope);
    if (allowed.size === 0) return { items: [], nextCursor: null, hasMore: false };

    const clauses: string[] = ["is_error = 1"];
    const params: (string | number)[] = [];
    if ((options?.scope?.surface ?? "current") === "current") {
      clauses.push("surface = 'current'");
    }
    if (options?.scope?.after !== undefined) {
      clauses.push("timestamp >= ?");
      params.push(options.scope.after);
    }
    if (options?.scope?.before !== undefined) {
      clauses.push("timestamp <= ?");
      params.push(options.scope.before);
    }
    if (options?.scope?.toolNames && options.scope.toolNames.length > 0) {
      clauses.push(
        `tool_name IS NOT NULL AND tool_name IN (${options.scope.toolNames.map(() => "?").join(", ")})`,
      );
      params.push(...options.scope.toolNames);
    }

    const rows = await this.sqlite.read<SearchDocRow>(
      `SELECT * FROM session_search_docs
       WHERE ${clauses.join(" AND ")}
       ORDER BY timestamp DESC, seq DESC`,
      ...params,
    );

    const filtered: Array<{ row: SearchDocRow; summary: SearchSessionInfo }> = [];
    for (const row of rows) {
      const summary = allowed.get(brand<SessionId>(row.session_id));
      if (!summary) continue;
      if (
        options?.scope?.filePaths &&
        options.scope.filePaths.length > 0 &&
        !matchesFilePathFilter(row.file_path, options.scope.filePaths)
      ) {
        continue;
      }
      filtered.push({ row, summary });
    }

    const page = filtered.slice(offset, offset + limit);
    const hasMore = offset + page.length < filtered.length;
    const items: FailureHit[] = await Promise.all(
      page.map(async ({ row, summary }) => {
        let nextMessages: SearchContextMessage[] = [];
        if (includeNextCount > 0) {
          const nextRows = await this.sqlite.read<SearchDocRow>(
            `SELECT * FROM session_search_docs
             WHERE session_id = ? AND seq > ? AND surface = 'current'
             ORDER BY seq ASC
             LIMIT ?`,
            row.session_id,
            row.seq,
            includeNextCount,
          );
          nextMessages = nextRows.map((r) => toContextMessage(r));
        }
        return {
          sessionId: summary.id,
          sessionTitle: summary.title,
          workspaceId: summary.workspaceId,
          messageId: brand<MessageId>(row.message_id),
          seq: row.seq,
          timestamp: row.timestamp,
          ...(row.tool_name ? { toolName: row.tool_name } : {}),
          ...(row.file_path ? { filePath: row.file_path } : {}),
          snippet: truncateSnippet(row.text_preview),
          nextMessages,
        };
      }),
    );

    return {
      items,
      nextCursor: hasMore ? offset + page.length : null,
      hasMore,
    };
  }
}
