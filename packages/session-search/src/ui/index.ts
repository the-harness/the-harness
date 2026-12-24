// @unocss-include
import { brand } from "@harness/brand";
import { inject, optionalInject } from "@harness/di";
import type { MessageId } from "@harness/llm";
import { RpcClientService } from "@harness/rpc";
import { UiSessionDigestService } from "@harness/session-digest/ui";
import type { SessionId } from "@harness/session-manager/types";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiSessionTitleService } from "@harness/session-title/ui";
import { StreamClientService } from "@harness/stream";
import type { ViewTitleAction } from "@harness/ui-components-view";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { onScopeDispose } from "reactivity";
import { ref, shallowRef, type ShallowRef } from "vue";
import { SessionSearchRpcContract, SessionSearchStreamContract } from "../contract.ts";
import {
  computeSearchScore,
  extractSnippet,
  matchTitle,
  validateRegexPattern,
} from "../match.ts";
import type {
  LayerIndexConfig,
  SearchCursor,
  SearchHit,
  SearchMessageType,
  SearchSessionHitsPage,
  SearchSessionsPage,
  SessionSearchConfig,
  SessionSearchMatch,
} from "../types.ts";

export interface SessionExtraHitsState {
  readonly hits: readonly SearchHit[];
  readonly hasMore: boolean;
  readonly nextCursor: number | null;
  readonly loading: boolean;
}

export class UiSessionSearchService {
  readonly query = ref("");
  readonly matchCase = ref(false);
  readonly wholeWord = ref(false);
  readonly regex = ref(false);
  readonly workspaceIds = ref<WorkspaceId[]>([]);
  readonly includeSubSessions = ref(true);
  readonly includeReasoning = ref(false);
  readonly detailsShown = ref(false);

  readonly searching = ref(false);
  readonly searched = ref(false);
  readonly error = ref<string | undefined>(undefined);
  readonly validationError = ref<string | undefined>(undefined);
  readonly results = shallowRef<readonly SessionSearchMatch[]>([]);
  readonly hasMore = ref(false);
  readonly nextCursor = shallowRef<SearchCursor | null>(null);
  readonly expandedSessionIds = ref<SessionId[]>([]);
  readonly extraHitsBySession = shallowRef<Record<string, SessionExtraHitsState>>({});
  readonly config = shallowRef<SessionSearchConfig | undefined>(undefined);
  readonly rebuilding = ref(false);
  readonly focusRequest: ShallowRef<{ readonly seq: number } | undefined> = shallowRef();

  private readonly streamClient = inject(StreamClientService).use(SessionSearchStreamContract);
  private readonly rpcClient = inject(RpcClientService).use(SessionSearchRpcContract);
  private readonly sessions = optionalInject(UiSessionManagerService);
  private readonly digests = optionalInject(UiSessionDigestService);
  private readonly titles = optionalInject(UiSessionTitleService);

  private activeController: AbortController | undefined;
  private debounceTimer: ReturnType<typeof setTimeout> | undefined;
  private focusSeq = 0;
  private generation = 0;
  private autoExpandResults = true;
  private readonly dismissedSessionIds = new Set<SessionId>();

  constructor() {
    onScopeDispose(() => {
      this.cancel();
    });
  }

  private buildMatchOptions() {
    return {
      matchCase: this.matchCase.value,
      wholeWord: this.wholeWord.value,
      regex: this.regex.value,
    };
  }

  private buildScope() {
    return {
      workspaceIds:
        this.workspaceIds.value.length > 0 ? [...this.workspaceIds.value] : undefined,
      includeSubSessions: this.includeSubSessions.value,
    };
  }

  private buildExcludeLayers() {
    return this.includeReasoning.value ? ([] as const) : (["reasoning"] as const);
  }

  private computeInstantTitleMatches(trimmed: string): SessionSearchMatch[] {
    if (!this.sessions || !this.digests || !this.titles) return [];
    const now = Date.now();
    const wsFilter =
      this.workspaceIds.value.length > 0 ? new Set(this.workspaceIds.value) : undefined;
    const matches: SessionSearchMatch[] = [];
    for (const session of this.sessions.sessions.value) {
      if (session.draft) continue;
      const sessionId = brand<SessionId>(session.id);
      const workspaceId = this.digests.workspaceId(session.id);
      const parentId = session.parentId !== undefined ? brand<SessionId>(session.parentId) : undefined;
      if (wsFilter && !wsFilter.has(workspaceId)) continue;
      if (!this.includeSubSessions.value && parentId !== undefined) continue;
      const title = this.titles.title(session.id);
      const matched = matchTitle(title, trimmed, this.buildMatchOptions());
      if (!matched) continue;
      const updatedAt = this.digests.updatedAt(session.id);
      const score = computeSearchScore(matched.quality, updatedAt, now);
      const snippetData = extractSnippet(title, matched.matchRanges);
      matches.push({
        sessionId,
        workspaceId,
        parentId,
        title,
        updatedAt,
        layer: "title",
        score,
        topHits: [
          {
            sessionId,
            layer: "title",
            seq: -1,
            batchIndex: -1,
            messageId: brand<MessageId>(session.id),
            timestamp: updatedAt,
            snippet: snippetData.snippet,
            matchRanges: snippetData.matchRanges,
            score,
            source: "live",
          },
        ],
        hasMoreHits: false,
      });
    }
    matches.sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt);
    return matches.slice(0, 20);
  }

  private mergeMatches(
    existing: readonly SessionSearchMatch[],
    incoming: readonly SessionSearchMatch[],
  ): SessionSearchMatch[] {
    const next = existing.filter((item) => !this.dismissedSessionIds.has(item.sessionId));
    const indexById = new Map(next.map((item, idx) => [item.sessionId, idx]));
    for (const item of incoming) {
      if (this.dismissedSessionIds.has(item.sessionId)) continue;
      const idx = indexById.get(item.sessionId);
      if (idx !== undefined) {
        // Lock position in-place to avoid list jumping; upgrade snippet/hits from backend.
        next[idx] = item;
      } else {
        indexById.set(item.sessionId, next.length);
        next.push(item);
      }
    }
    return next;
  }

  search(immediate = false): void {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = undefined;
    }
    if (this.activeController) {
      this.activeController.abort();
      this.activeController = undefined;
    }

    const trimmed = this.query.value.trim();
    const gen = ++this.generation;
    this.dismissedSessionIds.clear();
    this.autoExpandResults = true;
    this.results.value = [];
    this.expandedSessionIds.value = [];
    this.searched.value = false;
    this.error.value = undefined;
    this.validationError.value = undefined;
    this.extraHitsBySession.value = {};
    this.hasMore.value = false;
    this.nextCursor.value = null;

    if (!trimmed) {
      this.searching.value = false;
      this.searched.value = false;
      this.results.value = [];
      this.expandedSessionIds.value = [];
      return;
    }

    if (this.regex.value) {
      const regexErr = validateRegexPattern(trimmed);
      if (regexErr) {
        this.validationError.value = regexErr;
        this.searching.value = false;
        return;
      }
    }

    const instant = this.computeInstantTitleMatches(trimmed);
    if (instant.length > 0) {
      this.results.value = instant;
      this.expandedSessionIds.value = instant.slice(0, 5).map((m) => m.sessionId);
      this.autoExpandResults = false;
    }

    const delay = immediate ? 0 : 200;
    this.searching.value = true;
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = undefined;
      void this.runStreamSearch(trimmed, gen, instant.length > 0);
    }, delay);
  }

  private async runStreamSearch(
    trimmed: string,
    gen: number,
    hadInstant: boolean,
  ): Promise<void> {
    const controller = new AbortController();
    this.activeController = controller;
    let currentList: SessionSearchMatch[] = hadInstant ? [...this.results.value] : [];
    let backendSeen = new Set<SessionId>();

    try {
      for await (const event of this.streamClient.search(
        {
          query: trimmed,
          ...this.buildMatchOptions(),
          scope: this.buildScope(),
          excludeLayers: [...this.buildExcludeLayers()],
          limit: 30,
          maxHitsPerSession: 2,
        },
        controller.signal,
      )) {
        if (gen !== this.generation || controller.signal.aborted) return;
        if (event.type === "layer") {
          for (const item of event.items) backendSeen.add(item.sessionId);
          currentList = this.mergeMatches(currentList, event.items);
          this.results.value = currentList;
          if (this.autoExpandResults && currentList.length > 0) {
            this.autoExpandResults = false;
            this.expandedSessionIds.value = currentList.slice(0, 5).map((m) => m.sessionId);
          }
        } else if (event.type === "done") {
          const finalItems = currentList.filter(
            (item) => backendSeen.has(item.sessionId) && !this.dismissedSessionIds.has(item.sessionId),
          );
          this.results.value = finalItems;
          this.hasMore.value = event.page.hasMore;
          this.nextCursor.value = event.page.nextCursor;
          this.searched.value = true;
        }
      }
    } catch (err) {
      if (controller.signal.aborted || gen !== this.generation) return;
      this.error.value = err instanceof Error ? err.message : String(err);
    } finally {
      if (gen === this.generation) {
        this.searching.value = false;
        this.searched.value = true;
        if (this.activeController === controller) {
          this.activeController = undefined;
        }
      }
    }
  }

  async loadMore(): Promise<void> {
    const cursor = this.nextCursor.value;
    const trimmed = this.query.value.trim();
    if (!cursor || !trimmed || this.searching.value) return;
    const gen = this.generation;
    this.searching.value = true;
    this.error.value = undefined;
    try {
      const page = (await this.rpcClient.searchPage(
        {
          query: trimmed,
          ...this.buildMatchOptions(),
          scope: this.buildScope(),
          excludeLayers: [...this.buildExcludeLayers()],
          limit: 30,
          maxHitsPerSession: 2,
          cursor,
        },
        undefined,
      )) as SearchSessionsPage;
      if (gen !== this.generation) return;
      this.results.value = this.mergeMatches(this.results.value, page.items);
      this.hasMore.value = page.hasMore;
      this.nextCursor.value = page.nextCursor;
    } catch (err) {
      if (gen !== this.generation) return;
      this.error.value = err instanceof Error ? err.message : String(err);
    } finally {
      if (gen === this.generation) this.searching.value = false;
    }
  }

  async loadMoreSessionHits(sessionId: SessionId): Promise<void> {
    const trimmed = this.query.value.trim();
    if (!trimmed) return;
    const gen = this.generation;
    const prev = this.extraHitsBySession.value[sessionId];
    if (prev?.loading) return;

    this.error.value = undefined;
    const match = this.results.value.find((m) => m.sessionId === sessionId);
    const cursor = prev ? (prev.nextCursor ?? undefined) : undefined;

    this.extraHitsBySession.value = {
      ...this.extraHitsBySession.value,
      [sessionId]: {
        hits: prev?.hits ?? [],
        hasMore: prev?.hasMore ?? true,
        nextCursor: prev?.nextCursor ?? null,
        loading: true,
      },
    };

    try {
      const page = (await this.rpcClient.searchSessionHits(
        {
          sessionId,
          query: trimmed,
          ...this.buildMatchOptions(),
          excludeLayers: [...this.buildExcludeLayers()],
          cursor,
          limit: 20,
        },
        undefined,
      )) as SearchSessionHitsPage;
      if (gen !== this.generation || this.dismissedSessionIds.has(sessionId)) return;
      const seenIds = new Set((match?.topHits ?? []).map((h) => `${h.messageId}:${h.layer}`));
      const existingExtra = prev?.hits ?? [];
      for (const h of existingExtra) seenIds.add(`${h.messageId}:${h.layer}`);
      const fresh = page.hits.filter((hit) => {
        const id = `${hit.messageId}:${hit.layer}`;
        if (seenIds.has(id)) return false;
        seenIds.add(id);
        return true;
      });
      this.extraHitsBySession.value = {
        ...this.extraHitsBySession.value,
        [sessionId]: {
          hits: [...existingExtra, ...fresh],
          hasMore: page.hasMore,
          nextCursor: page.nextCursor,
          loading: false,
        },
      };
    } catch (err) {
      if (gen !== this.generation || this.dismissedSessionIds.has(sessionId)) return;
      this.error.value = err instanceof Error ? err.message : String(err);
      this.extraHitsBySession.value = {
        ...this.extraHitsBySession.value,
        [sessionId]: {
          hits: prev?.hits ?? [],
          hasMore: prev?.hasMore ?? match?.hasMoreHits ?? false,
          nextCursor: prev?.nextCursor ?? null,
          loading: false,
        },
      };
    }
  }

  toggleSessionExpanded(sessionId: SessionId): void {
    this.autoExpandResults = false;
    const idx = this.expandedSessionIds.value.indexOf(sessionId);
    if (idx === -1) {
      this.expandedSessionIds.value = [...this.expandedSessionIds.value, sessionId];
    } else {
      const next = [...this.expandedSessionIds.value];
      next.splice(idx, 1);
      this.expandedSessionIds.value = next;
    }
  }

  expandAll(): void {
    this.autoExpandResults = false;
    this.expandedSessionIds.value = this.results.value.map((m) => m.sessionId);
  }

  collapseAll(): void {
    this.autoExpandResults = false;
    this.expandedSessionIds.value = [];
  }

  dismissSession(sessionId: SessionId): void {
    this.dismissedSessionIds.add(sessionId);
    this.results.value = this.results.value.filter((m) => m.sessionId !== sessionId);
  }

  cancel(): void {
    this.generation++;
    this.extraHitsBySession.value = Object.fromEntries(
      Object.entries(this.extraHitsBySession.value).map(([id, state]) => [id, { ...state, loading: false }]),
    );
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = undefined;
    }
    if (this.activeController) {
      this.activeController.abort();
      this.activeController = undefined;
    }
    this.searching.value = false;
  }

  clear(): void {
    this.cancel();
    this.generation++;
    this.query.value = "";
    this.results.value = [];
    this.searched.value = false;
    this.error.value = undefined;
    this.validationError.value = undefined;
    this.hasMore.value = false;
    this.nextCursor.value = null;
    this.expandedSessionIds.value = [];
    this.extraHitsBySession.value = {};
  }

  async loadConfig(): Promise<SessionSearchConfig> {
    const resolved = (await this.rpcClient.getConfig(undefined as never, undefined as never)) as SessionSearchConfig;
    this.config.value = resolved;
    return resolved;
  }

  async updateConfig(
    patch: Partial<Record<SearchMessageType, LayerIndexConfig>>,
  ): Promise<SessionSearchConfig> {
    const resolved = (await this.rpcClient.updateConfig(
      patch,
      undefined as never,
    )) as SessionSearchConfig;
    this.config.value = resolved;
    return resolved;
  }

  async rebuildIndex(): Promise<void> {
    if (this.rebuilding.value) return;
    this.rebuilding.value = true;
    try {
      await this.rpcClient.rebuildIndex(undefined as never, undefined as never);
    } finally {
      this.rebuilding.value = false;
    }
  }

  requestFocus(): void {
    this.focusRequest.value = { seq: ++this.focusSeq };
  }

  buildTitleActions(): ViewTitleAction[] {
    return [
      {
        id: "search-refresh-or-stop",
        title: "Refresh / Stop Search",
        icon: "i-codicon-refresh text-[14px]",
        run: () => {
          if (this.searching.value) {
            this.cancel();
          } else if (this.query.value.trim()) {
            this.search(true);
          }
        },
      },
      {
        id: "search-clear",
        title: "Clear Search Results",
        icon: "i-codicon-clear-all text-[14px]",
        run: () => this.clear(),
      },
      {
        id: "search-collapse-all",
        title: "Collapse All",
        icon: "i-codicon-collapse-all text-[14px]",
        run: () => this.collapseAll(),
      },
    ];
  }
}
