```ts
class SessionSearchService {
  constructor();
  getConfig(): SessionSearchConfig; // Get per-message-layer index toggles and truncation limits
  updateConfig(patch: Partial<Record<SearchMessageType, LayerIndexConfig>>): Promise<SessionSearchConfig>; // Update and persist layer index config
  rebuildIndex(): Promise<void>; // Clear and rebuild full FTS5 index
  scheduleIndex(sessionId: SessionId): void; // Debounced incremental index scheduling
  syncSession(sessionId: SessionId): Promise<void>; // Immediately sync incremental index for a single session
  syncAll(options?: { readonly batchSize?: number; readonly signal?: AbortSignal }): Promise<void>; // Startup reconciliation: backfill unsynced sessions in batches
  removeSession(sessionId: SessionId): void; // Delete session index state and documents
  searchSessions(options: SearchSessionsOptions): AsyncIterable<SearchSessionsEvent>; // Streaming tiered session search
  searchSessionsPage(options: SearchSessionsOptions & { readonly cursor?: SearchCursor }): Promise<SearchSessionsPage>; // Tiered relay cursor pagination
  searchSessionHits(options: SearchSessionHitsOptions): Promise<SearchSessionHitsPage>; // Cursor-paginated search by (session_id, seq) within a session
  getOverview(options?: GetOverviewOptions): Promise<SearchOverviewResult>; // Workspace and recent sessions overview
  findSessions(options?: FindSessionsOptions): Promise<FindSessionsPage>; // Structured session lookup by workspace, time range, and ID fragment
  getMessageContext(options: GetMessageContextOptions): Promise<MessageContextResult>; // Expand message context window by timeline or parent chain
  getSessionMessages(options: GetSessionMessagesOptions): Promise<SessionMessagesPage>; // Cursor-paginated message slice browsing within a session
  getRawMessage(options: GetRawMessageOptions): Promise<RawMessageResult | null>; // Read untruncated raw message content in chunks
  getFileHistory(options: GetFileHistoryOptions): Promise<FileHistoryPage>; // Search tool calls and results history by file path
  getFailures(options?: GetFailuresOptions): Promise<FailuresPage>; // Search failed tool calls and subsequent messages
}

// @harness/session-search/match: shared pure functions (foldText, validateRegexPattern, extractRegexLiterals, matchRegex, matchLexical, matchTitle, extractSnippet, computeSearchScore, isNoisyMatch, isCjk, extractCjkRuns, extractCjkGrams)
// @harness/session-search/types: type and constant definitions with no runtime entry
// @harness/session-search/contract: SessionSearchStreamContract and SessionSearchRpcContract
// @harness/session-search/ui: UiSessionSearchService (instant frontend filtering + backend streaming merge, pagination, config management, cancellation, focusRequest, and requestFocus())
// @harness/session-search/ptc
const useHistorySearchPtcNamespace: () => void; // Registers the HistorySearch PtcNamespace via @harness/ptc-namespaces
```
