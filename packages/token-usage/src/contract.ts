import { brandedSchema } from "@harness/brand/zod";
import type { MessageId } from "@harness/llm";
import type { ModelId, ModelProviderId } from "@harness/model";
import type { UsageCost } from "@harness/model-pricing";
import { defineRpcContract, rpc } from "@harness/rpc";
import type { SessionId } from "@harness/session-manager/types";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { z } from "zod";
import type {
  CacheBustEvent,
  LowCacheHitModelDiagnostic,
  TokenUsageAggregation,
  TokenUsageBucketGranularity,
  TokenUsageDailyHeatmapEntry,
  TokenUsageGroup,
  TokenUsageGroupDimension,
  TokenUsageGroupQuery,
  TokenUsageModelGroup,
  TokenUsageQuery,
  TokenUsageRecordCursor,
  TokenUsageRecordFilter,
  TokenUsageRecordStatus,
  TokenUsageRepriceFilter,
  TokenUsageRepriceResult,
  TokenUsageStreak,
  TokenUsageTimeBucket,
  TokenUsageTimeRange,
  TokenUsageTotals,
} from "./types.ts";

export type {
  CacheBustEvent,
  LowCacheHitModelDiagnostic,
  TokenUsageBucketGranularity,
  TokenUsageDailyHeatmapEntry,
  TokenUsageGroup,
  TokenUsageGroupDimension,
  TokenUsageGroupQuery,
  TokenUsageModelGroup,
  TokenUsageQuery,
  TokenUsageRecordCursor,
  TokenUsageRecordFilter,
  TokenUsageRecordStatus,
  TokenUsageRepriceFilter,
  TokenUsageRepriceResult,
  TokenUsageStreak,
  TokenUsageTimeBucket,
  TokenUsageTimeRange,
  TokenUsageTotals,
};

export interface TokenUsageBucketsDto {
  readonly inputTokens: number;
  readonly outputTokens?: number;
  readonly cacheReadTokens?: number;
  readonly cacheWriteTokens?: number;
  readonly reasoningTokens?: number;
}

export interface TokenUsageRecordDto {
  readonly id: string;
  readonly sessionId?: SessionId;
  readonly parentSessionId?: SessionId;
  readonly rootSessionId?: SessionId;
  readonly workspaceId?: WorkspaceId;
  readonly messageId?: MessageId;
  readonly sourceType: string;
  readonly sourcePath: string;
  readonly sourceLabel: string;
  readonly sessionTitle?: string;
  readonly providerId: ModelProviderId;
  readonly modelId: ModelId;
  readonly servedModelId?: string;
  readonly status: TokenUsageRecordStatus;
  readonly usage: TokenUsageBucketsDto;
  readonly cost?: UsageCost;
  readonly createdAt: number;
}

export interface TokenUsageRecordsPageDto {
  readonly records: readonly TokenUsageRecordDto[];
  readonly nextCursor?: TokenUsageRecordCursor;
  readonly hasMore: boolean;
}

export interface TokenUsageSourceGroupDto extends TokenUsageGroup<string> {
  readonly label: string;
}

export interface TokenUsageSessionGroupDto extends TokenUsageGroup<SessionId> {
  readonly title?: string;
}

export interface SessionTokenUsageSummaryDto {
  readonly sessionId: SessionId;
  readonly totals: TokenUsageTotals;
  readonly byModel: readonly TokenUsageModelGroup[];
  readonly bySource: readonly TokenUsageSourceGroupDto[];
  readonly lastRecord?: TokenUsageRecordDto;
}

export interface TokenUsageAggregationDto
  extends Omit<TokenUsageAggregation, "bySource" | "bySession"> {
  readonly bySource: readonly TokenUsageSourceGroupDto[];
  readonly bySession: readonly TokenUsageSessionGroupDto[];
}

export interface TokenUsageSliceDto {
  readonly key: Partial<Record<TokenUsageGroupDimension, string | null>>;
  readonly totals: TokenUsageTotals;
  readonly label?: string;
  readonly providerId?: ModelProviderId;
}

export const TokenUsageRecordStatusSchema = z.enum(["completed", "failed", "canceled", "retried"]);

export const TokenUsageTimeRangeSchema = z.object({
  from: z.number().optional(),
  to: z.number().optional(),
});

export const TokenUsageRecordCursorSchema = z.object({
  createdAt: z.number(),
  id: z.string(),
});

export const TokenUsageBucketGranularitySchema = z.enum(["hour", "day", "week"]);

export const TokenUsageGroupDimensionSchema = z.enum([
  "provider",
  "model",
  "servedModel",
  "workspace",
  "rootSession",
  "session",
  "source",
  "timeBucket",
]);

const TokenUsageBaseFilterShape = {
  timeRange: TokenUsageTimeRangeSchema.optional(),
  workspaceId: brandedSchema<WorkspaceId>(z.string()).optional(),
  sessionId: brandedSchema<SessionId>(z.string()).optional(),
  rootSessionId: brandedSchema<SessionId>(z.string()).optional(),
  providerId: brandedSchema<ModelProviderId>(z.string()).optional(),
  modelId: brandedSchema<ModelId>(z.string()).optional(),
  sourceType: z.string().optional(),
  sourcePathPrefix: z.string().optional(),
  statuses: z.array(TokenUsageRecordStatusSchema).readonly().optional(),
  unpricedOnly: z.boolean().optional(),
  search: z.string().optional(),
};

export const TokenUsageRecordFilterSchema = z.object({
  ...TokenUsageBaseFilterShape,
  cursor: TokenUsageRecordCursorSchema.optional(),
  limit: z.number().int().positive().max(1000).optional(),
  offset: z.number().int().nonnegative().optional(),
  order: z.enum(["asc", "desc"]).optional(),
});

export const TokenUsageQuerySchema = z.object({
  ...TokenUsageBaseFilterShape,
  tz: z.string().optional(),
  granularity: TokenUsageBucketGranularitySchema.optional(),
  lowCacheHitThreshold: z.number().optional(),
  lowCacheHitMinCalls: z.number().int().nonnegative().optional(),
});

export const TokenUsageGroupQuerySchema = TokenUsageQuerySchema.extend({
  groupBy: z.array(TokenUsageGroupDimensionSchema).readonly(),
  sourceDepth: z.number().int().positive().optional(),
});

export const TokenUsageRepriceFilterSchema = z.object(TokenUsageBaseFilterShape);

export const SessionTokenUsageStateSyncContract = defineStateSyncContract("tokenUsage:session", {
  own: stateSync.value(z.custom<SessionTokenUsageSummaryDto>()),
  family: stateSync.value(z.custom<SessionTokenUsageSummaryDto>()),
  cacheBusts: stateSync.value(z.custom<readonly CacheBustEvent[]>()),
});

export const TokenUsageAmbientStateSyncContract = defineStateSyncContract("tokenUsage:ambient", {
  today: stateSync.value(z.custom<TokenUsageTotals | undefined>()),
});

export const TokenUsageRpcContract = defineRpcContract("tokenUsage", {
  query: rpc.call(TokenUsageQuerySchema.optional(), z.custom<TokenUsageAggregationDto>()),
  queryGroups: rpc.call(TokenUsageGroupQuerySchema, z.custom<readonly TokenUsageSliceDto[]>()),
  queryRecordsPage: rpc.call(
    TokenUsageRecordFilterSchema.optional(),
    z.custom<TokenUsageRecordsPageDto>(),
  ),
  reprice: rpc.call(TokenUsageRepriceFilterSchema.optional(), z.custom<TokenUsageRepriceResult>()),
});
