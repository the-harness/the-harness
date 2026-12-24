```ts
// @harness/token-usage
class TokenUsageStore {
  readonly revision: number; // Reactive revision incremented on record(), reprice(), and clearSession()
  record(entry: TokenUsageRecordInput): TokenUsageRecord; // Settles cost via optional ModelPricingService, updates active family cache, and enqueues SQLite write synchronously
  reprice(filter?: TokenUsageRepriceFilter): Promise<TokenUsageRepriceResult>; // Re-evaluates matching records via active ModelPricingService strategies; skips offline providers while preserving original snapshots
  query(filter?: TokenUsageQuery): Promise<TokenUsageAggregation>; // Pushes filtered aggregation to SQLite with IANA tz bucketing, multi-dimensional groupings, multi-currency totals, heatmap, streak, and low-cache-hit diagnostics
  queryGroups(filter: TokenUsageGroupQuery): Promise<readonly TokenUsageSlice[]>; // Multi-dimensional groupBy slicing (provider, model, servedModel, workspace, rootSession, session, source with optional sourceDepth, timeBucket)
  queryRecords(filter?: TokenUsageRecordFilter): Promise<readonly TokenUsageRecord[]>; // Queries raw persisted records from SQLite
  queryRecordsPage(filter?: TokenUsageRecordFilter): Promise<TokenUsageRecordsPage>; // Keyset cursor-paginated record query with optional case-insensitive search and hasMore detection
  clearSession(sessionId: SessionId): void; // Explicitly deletes persisted records for a session
  flush(): Promise<void>; // Waits for accepted SQLite writes to flush to disk
}

interface SessionTokenUsageServiceOptions {
  readonly id?: SessionId;
}

class SessionTokenUsageService {
  readonly id: SessionId;
  readonly own: ComputedRef<SessionTokenUsageSummary>; // Reactive usage summary for this session only
  readonly family: ComputedRef<SessionTokenUsageSummary>; // Reactive usage summary for this session and all strict descendants (including archived/removed subagents)
  readonly subtreeRecords: ComputedRef<readonly TokenUsageRecord[]>; // Raw subtree records for per-viewer SessionRead filtering
  readonly cacheBusts: ComputedRef<readonly CacheBustEvent[]>; // Reactive cache-bust events for consecutive steps with sharp cacheReadTokens drops
  constructor(options?: SessionTokenUsageServiceOptions);
}

class TokenUsageModelService extends ModelService {
  constructor(inner: ModelService, store: TokenUsageStore, options?: TokenUsageModelServiceOptions); // Wraps ModelService.stream() to record retried attempts and final usage with single settlement
}

// @harness/token-usage/contract
const SessionTokenUsageStateSyncContract: StateSyncContract<{
  own: SessionTokenUsageSummaryDto;
  family: SessionTokenUsageSummaryDto;
  cacheBusts: readonly CacheBustEvent[];
}>; // namespace "tokenUsage:session"

const TokenUsageAmbientStateSyncContract: StateSyncContract<{
  today: TokenUsageTotals | undefined;
}>; // namespace "tokenUsage:ambient"

const TokenUsageRpcContract: RpcContract<{
  query: (filter?: TokenUsageQuery) => TokenUsageAggregationDto;
  queryGroups: (filter: TokenUsageGroupQuery) => readonly TokenUsageSliceDto[];
  queryRecordsPage: (filter?: TokenUsageRecordFilter) => TokenUsageRecordsPageDto;
  reprice: (filter?: TokenUsageRepriceFilter) => TokenUsageRepriceResult;
}>; // namespace "tokenUsage"

// @harness/token-usage/setups
const useTokenUsage: Setup; // Hooks ModelProviderManager.hooks.wrapModelService to record all ModelService calls into TokenUsageStore
const useSessionTokenUsageSetupHook: Setup; // Registers SessionTokenUsageService on each session scope via SessionManager.hooks.setup
const useTokenUsageRootHandlers: Setup; // Registers TokenUsageRpcContract and TokenUsageAmbientStateSyncContract on root scope
const useTokenUsageSessionHandlers: Setup; // Registers SessionTokenUsageStateSyncContract in each session scope via SessionManager.hooks.setup

// @harness/token-usage/ui
class UiTokenUsageService {
  readonly today: ComputedRef<TokenUsageTotals | undefined>; // Reactive ambient totals for today
  readonly isOpen: Ref<boolean>; // Whether the Token Usage Analytics dialog is open
  readonly pendingFocus: Ref<AnalyticsFocusRequest | null>; // Pending analytics drill-down focus request
  openAnalytics(focus?: AnalyticsFocusRequest): void; // Opens the Token Usage Analytics dialog and optionally stages a drill-down focus target
  closeAnalytics(): void; // Closes the Token Usage Analytics dialog
  focusAnalytics(request: AnalyticsFocusRequest): void; // Stages a drill-down focus target for the analytics dialog
  consumePendingFocus(): AnalyticsFocusRequest | null; // Reads and clears pendingFocus
  forSession(sessionId: SessionId): SessionTokenUsageView; // Subscribes to SessionTokenUsageStateSyncContract for a session scope
  query(filter?: TokenUsageQuery): Promise<TokenUsageAggregationDto>; // Queries aggregated usage via TokenUsageRpcContract
  queryGroups(filter: TokenUsageGroupQuery): Promise<readonly TokenUsageSliceDto[]>; // Queries grouped usage slices via TokenUsageRpcContract
  queryRecordsPage(filter?: TokenUsageRecordFilter): Promise<TokenUsageRecordsPageDto>; // Queries keyset-paginated usage records via TokenUsageRpcContract
  reprice(filter?: TokenUsageRepriceFilter): Promise<TokenUsageRepriceResult>; // Triggers server-side repricing via TokenUsageRpcContract
}
const TokenUsageDialog: Component; // Centered Settings-style dialog hosting TokenUsageAnalyticsTab

// @harness/token-usage/workbench
const useTokenUsageStatusBar: Setup; // Registers right-aligned Today usage item in UiStatusBarService
const useTokenUsageCommands: Setup; // Registers "tokenUsage.openAnalytics" command in UiCommandsService
```
