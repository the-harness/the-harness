import type { LlmUsage, MessageId } from "@harness/llm";
import type { ModelId, ModelProviderId, ModelUsageSource } from "@harness/model";
import type { UsageCost } from "@harness/model-pricing";
import type { SessionId } from "@harness/session-manager/types";
import type { WorkspaceId } from "@harness/workspace-catalog/types";

export type TokenUsageRecordStatus = "completed" | "failed" | "canceled" | "retried";

export interface TokenUsageRecordInput {
  readonly id?: string;
  readonly sessionId?: SessionId;
  readonly parentSessionId?: SessionId;
  readonly rootSessionId?: SessionId;
  readonly workspaceId?: WorkspaceId;
  readonly messageId?: MessageId | string;
  readonly source?: ModelUsageSource;
  readonly providerId: ModelProviderId;
  readonly modelId: ModelId;
  readonly servedModelId?: string;
  readonly status: TokenUsageRecordStatus;
  readonly usage: LlmUsage;
  readonly cost?: UsageCost;
  readonly createdAt?: number;
}

export interface TokenUsageRecord {
  readonly id: string;
  readonly sessionId?: SessionId;
  readonly parentSessionId?: SessionId;
  readonly rootSessionId?: SessionId;
  readonly workspaceId?: WorkspaceId;
  readonly messageId?: MessageId;
  readonly sourceType: string;
  readonly sourcePath: string;
  readonly source: ModelUsageSource;
  readonly providerId: ModelProviderId;
  readonly modelId: ModelId;
  readonly servedModelId?: string;
  readonly status: TokenUsageRecordStatus;
  readonly usage: LlmUsage;
  readonly cost?: UsageCost;
  readonly createdAt: number;
}

export interface TokenUsageTotals {
  readonly calls: number;
  readonly completedCalls: number;
  readonly failedCalls: number;
  readonly canceledCalls: number;
  readonly retriedCalls: number;
  readonly inputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens: number;
  readonly totalInputTokens: number;
  readonly processedTokens: number;
  readonly netTokens: number;
  readonly cacheHitRate?: number;
  readonly costByCurrency: Readonly<Record<string, number>>;
  readonly cacheSavingsByCurrency: Readonly<Record<string, number>>;
  readonly unpricedCalls: number;
  readonly unpricedTokens: number;
  readonly hasUnknownCacheRead: boolean;
  readonly hasUnknownOutput: boolean;
  readonly hasUnknownReasoning: boolean;
}

export interface TokenUsageTimeRange {
  readonly from?: number; // Inclusive epoch ms
  readonly to?: number; // Inclusive epoch ms
}

export interface TokenUsageRecordCursor {
  readonly createdAt: number;
  readonly id: string;
}

export interface TokenUsageRecordFilter {
  readonly timeRange?: TokenUsageTimeRange;
  readonly workspaceId?: WorkspaceId;
  readonly sessionId?: SessionId;
  readonly rootSessionId?: SessionId;
  readonly providerId?: ModelProviderId;
  readonly modelId?: ModelId;
  readonly sourceType?: string;
  readonly sourcePathPrefix?: string;
  readonly statuses?: readonly TokenUsageRecordStatus[];
  readonly unpricedOnly?: boolean;
  readonly search?: string;
  readonly cursor?: TokenUsageRecordCursor;
  readonly limit?: number;
  readonly offset?: number;
  readonly order?: "asc" | "desc";
}

export interface TokenUsageRecordsPage {
  readonly records: readonly TokenUsageRecord[];
  readonly nextCursor?: TokenUsageRecordCursor;
  readonly hasMore: boolean;
}

export type TokenUsageBucketGranularity = "hour" | "day" | "week";

export type TokenUsageGroupDimension =
  | "provider"
  | "model"
  | "servedModel"
  | "workspace"
  | "rootSession"
  | "session"
  | "source"
  | "timeBucket";

export interface TokenUsageQuery
  extends Omit<TokenUsageRecordFilter, "limit" | "offset" | "order" | "cursor"> {
  readonly tz?: string; // IANA timezone, e.g. "Asia/Shanghai" or "UTC"
  readonly granularity?: TokenUsageBucketGranularity;
  readonly lowCacheHitThreshold?: number;
  readonly lowCacheHitMinCalls?: number;
}

export interface TokenUsageGroupQuery extends TokenUsageQuery {
  readonly groupBy: readonly TokenUsageGroupDimension[];
  readonly sourceDepth?: number; // 1-based depth along sourcePath (1 = top-level category under ModelUsageSource, 2 = subclass, omitted = leaf sourceType)
}

export interface TokenUsageSlice {
  readonly key: Partial<Record<TokenUsageGroupDimension, string | null>>;
  readonly totals: TokenUsageTotals;
}

export interface TokenUsageRepriceFilter
  extends Omit<TokenUsageRecordFilter, "limit" | "offset" | "order" | "cursor"> {}

export interface TokenUsageRepriceResult {
  readonly repriced: number;
  readonly skipped: number;
}

export interface TokenUsageTimeBucket {
  readonly bucket: string;
  readonly totals: TokenUsageTotals;
}

export interface TokenUsageGroup<TKey extends string = string> {
  readonly key: TKey;
  readonly totals: TokenUsageTotals;
}

export interface TokenUsageModelGroup {
  readonly providerId: ModelProviderId;
  readonly modelId: ModelId;
  readonly totals: TokenUsageTotals;
}

export interface TokenUsageDailyHeatmapEntry {
  readonly date: string; // YYYY-MM-DD in query tz
  readonly calls: number;
  readonly processedTokens: number;
  readonly costByCurrency: Readonly<Record<string, number>>;
}

export interface TokenUsageStreak {
  readonly currentDays: number;
  readonly longestDays: number;
  readonly activeDays: number;
  readonly lastActiveDate?: string;
}

export interface LowCacheHitModelDiagnostic {
  readonly providerId: ModelProviderId;
  readonly modelId: ModelId;
  readonly calls: number;
  readonly knownCacheCalls: number;
  readonly cacheHitRate: number;
  readonly totalInputTokens: number;
  readonly cacheReadTokens: number;
}

export interface TokenUsageAggregation {
  readonly totals: TokenUsageTotals;
  readonly timeline: readonly TokenUsageTimeBucket[];
  readonly byModel: readonly TokenUsageModelGroup[];
  readonly byProvider: readonly TokenUsageGroup<ModelProviderId>[];
  readonly bySource: readonly TokenUsageGroup<string>[];
  readonly bySession: readonly TokenUsageGroup<SessionId>[];
  readonly byWorkspace: readonly TokenUsageGroup<WorkspaceId>[];
  readonly heatmap: readonly TokenUsageDailyHeatmapEntry[];
  readonly streak: TokenUsageStreak;
  readonly lowCacheHitModels: readonly LowCacheHitModelDiagnostic[];
}

export interface SessionTokenUsageSummary {
  readonly sessionId: SessionId;
  readonly totals: TokenUsageTotals;
  readonly byModel: readonly TokenUsageModelGroup[];
  readonly bySource: readonly TokenUsageGroup<string>[];
  readonly lastRecord?: TokenUsageRecord;
}

export interface CacheBustEvent {
  readonly recordId: string;
  readonly previousRecordId: string;
  readonly sessionId: SessionId;
  readonly providerId: ModelProviderId;
  readonly modelId: ModelId;
  readonly previousCacheReadTokens: number;
  readonly currentCacheReadTokens: number;
  readonly previousCacheHitRate: number;
  readonly currentCacheHitRate: number;
  readonly dropRatio: number;
  readonly createdAt: number;
}
