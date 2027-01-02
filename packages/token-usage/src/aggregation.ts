import { brand } from "@harness/brand";
import {
  CacheReadTokensField,
  CacheWriteTokensField,
  InputTokensField,
  OutputTokensField,
  ReasoningTokensField,
  type LlmUsage,
} from "@harness/llm";
import type { ModelId, ModelProviderId } from "@harness/model";
import type { SessionId } from "@harness/session-manager/types";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { deserializeCost, type TokenUsageRow } from "./codec.ts";
import type {
  CacheBustEvent,
  LowCacheHitModelDiagnostic,
  SessionTokenUsageSummary,
  TokenUsageAggregation,
  TokenUsageBucketGranularity,
  TokenUsageDailyHeatmapEntry,
  TokenUsageGroup,
  TokenUsageGroupDimension,
  TokenUsageGroupQuery,
  TokenUsageModelGroup,
  TokenUsageQuery,
  TokenUsageRecord,
  TokenUsageRecordStatus,
  TokenUsageSlice,
  TokenUsageStreak,
  TokenUsageTimeBucket,
  TokenUsageTotals,
} from "./types.ts";

const DEFAULT_LOW_CACHE_HIT_THRESHOLD = 0.3;
const DEFAULT_LOW_CACHE_HIT_MIN_CALLS = 3;
const MIN_CACHE_BUST_PREV_TOKENS = 1024;
const MIN_CACHE_BUST_PREV_HIT_RATE = 0.3;
const MIN_CACHE_BUST_DROP_RATIO = 0.5;
const MIN_CACHE_BUST_HIT_RATE_DROP = 0.25;

interface MutableTotals {
  calls: number;
  completedCalls: number;
  failedCalls: number;
  canceledCalls: number;
  retriedCalls: number;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  totalInputTokens: number;
  processedTokens: number;
  netTokens: number;
  knownCacheReadSum: number;
  knownCacheInputSum: number;
  knownCacheCalls: number;
  costByCurrency: Record<string, number>;
  cacheSavingsByCurrency: Record<string, number>;
  unpricedCalls: number;
  unpricedTokens: number;
  hasUnknownCacheRead: boolean;
  hasUnknownOutput: boolean;
  hasUnknownReasoning: boolean;
}

interface AggregatableItem {
  readonly status: TokenUsageRecordStatus;
  readonly inputTokens: number;
  readonly cacheReadTokens?: number;
  readonly cacheWriteTokens: number;
  readonly outputTokens?: number;
  readonly reasoningTokens?: number;
  readonly costAmount?: number;
  readonly costCurrency?: string;
  readonly cacheSavings?: number;
}

function createMutableTotals(): MutableTotals {
  return {
    calls: 0,
    completedCalls: 0,
    failedCalls: 0,
    canceledCalls: 0,
    retriedCalls: 0,
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    totalInputTokens: 0,
    processedTokens: 0,
    netTokens: 0,
    knownCacheReadSum: 0,
    knownCacheInputSum: 0,
    knownCacheCalls: 0,
    costByCurrency: {},
    cacheSavingsByCurrency: {},
    unpricedCalls: 0,
    unpricedTokens: 0,
    hasUnknownCacheRead: false,
    hasUnknownOutput: false,
    hasUnknownReasoning: false,
  };
}

function addItemToTotals(acc: MutableTotals, item: AggregatableItem): void {
  acc.calls += 1;
  switch (item.status) {
    case "completed":
      acc.completedCalls += 1;
      break;
    case "failed":
      acc.failedCalls += 1;
      break;
    case "canceled":
      acc.canceledCalls += 1;
      break;
    case "retried":
      acc.retriedCalls += 1;
      break;
  }

  const input = item.inputTokens;
  const cacheRead = item.cacheReadTokens;
  const cacheWrite = item.cacheWriteTokens;
  const output = item.outputTokens;
  const reasoning = item.reasoningTokens;

  const totalInput = input + (cacheRead ?? 0) + cacheWrite;
  const processed = totalInput + (output ?? 0);
  const net = input + (output ?? 0);

  acc.inputTokens += input;
  acc.cacheWriteTokens += cacheWrite;
  acc.totalInputTokens += totalInput;
  acc.processedTokens += processed;
  acc.netTokens += net;

  if (cacheRead === undefined) {
    acc.hasUnknownCacheRead = true;
  } else {
    acc.cacheReadTokens += cacheRead;
    acc.knownCacheReadSum += cacheRead;
    acc.knownCacheInputSum += totalInput;
    acc.knownCacheCalls += 1;
  }

  if (output === undefined) {
    acc.hasUnknownOutput = true;
  } else {
    acc.outputTokens += output;
  }

  if (reasoning === undefined) {
    acc.hasUnknownReasoning = true;
  } else {
    acc.reasoningTokens += reasoning;
  }

  if (item.costAmount !== undefined && item.costCurrency !== undefined) {
    acc.costByCurrency[item.costCurrency] =
      (acc.costByCurrency[item.costCurrency] ?? 0) + item.costAmount;
    if (item.cacheSavings !== undefined) {
      acc.cacheSavingsByCurrency[item.costCurrency] =
        (acc.cacheSavingsByCurrency[item.costCurrency] ?? 0) + item.cacheSavings;
    }
  } else {
    acc.unpricedCalls += 1;
    acc.unpricedTokens += processed;
  }
}

function finalizeTotals(acc: MutableTotals): TokenUsageTotals {
  const rate =
    acc.knownCacheCalls > 0 && acc.knownCacheInputSum > 0
      ? acc.knownCacheReadSum / acc.knownCacheInputSum
      : undefined;
  return {
    calls: acc.calls,
    completedCalls: acc.completedCalls,
    failedCalls: acc.failedCalls,
    canceledCalls: acc.canceledCalls,
    retriedCalls: acc.retriedCalls,
    inputTokens: acc.inputTokens,
    cacheReadTokens: acc.cacheReadTokens,
    cacheWriteTokens: acc.cacheWriteTokens,
    outputTokens: acc.outputTokens,
    reasoningTokens: acc.reasoningTokens,
    totalInputTokens: acc.totalInputTokens,
    processedTokens: acc.processedTokens,
    netTokens: acc.netTokens,
    ...(rate !== undefined ? { cacheHitRate: rate } : {}),
    costByCurrency: acc.costByCurrency,
    cacheSavingsByCurrency: acc.cacheSavingsByCurrency,
    unpricedCalls: acc.unpricedCalls,
    unpricedTokens: acc.unpricedTokens,
    hasUnknownCacheRead: acc.hasUnknownCacheRead,
    hasUnknownOutput: acc.hasUnknownOutput,
    hasUnknownReasoning: acc.hasUnknownReasoning,
  };
}

function recordToAggregatable(record: TokenUsageRecord): AggregatableItem {
  return {
    status: record.status,
    inputTokens: record.usage.get(InputTokensField) ?? 0,
    cacheReadTokens: record.usage.get(CacheReadTokensField),
    cacheWriteTokens: record.usage.get(CacheWriteTokensField) ?? 0,
    outputTokens: record.usage.get(OutputTokensField),
    reasoningTokens: record.usage.get(ReasoningTokensField),
    costAmount: record.cost?.amount,
    costCurrency: record.cost?.currency,
    cacheSavings: record.cost?.cacheSavings,
  };
}

function rowToAggregatable(row: TokenUsageRow): AggregatableItem {
  const cost = row.cost_json ? deserializeCost(row.cost_json) : undefined;
  return {
    status: row.status as TokenUsageRecordStatus,
    inputTokens: row.input_tokens ?? 0,
    cacheReadTokens: row.cache_read_tokens ?? undefined,
    cacheWriteTokens: row.cache_write_tokens ?? 0,
    outputTokens: row.output_tokens ?? undefined,
    reasoningTokens: row.reasoning_tokens ?? undefined,
    costAmount: row.cost_amount ?? cost?.amount,
    costCurrency: row.cost_currency ?? cost?.currency,
    cacheSavings: cost?.cacheSavings,
  };
}

function createDateFormatter(tz: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  });
}

interface LocalDateParts {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly dateKey: string; // YYYY-MM-DD
  readonly hourKey: string; // YYYY-MM-DDTHH
}

function extractLocalParts(epochMs: number, formatter: Intl.DateTimeFormat): LocalDateParts {
  const parts = formatter.formatToParts(new Date(epochMs));
  let year = "1970";
  let month = "01";
  let day = "01";
  let hour = "00";
  for (const part of parts) {
    if (part.type === "year") year = part.value;
    else if (part.type === "month") month = part.value;
    else if (part.type === "day") day = part.value;
    else if (part.type === "hour") hour = part.value === "24" ? "00" : part.value;
  }
  const dateKey = `${year}-${month}-${day}`;
  return {
    year: Number(year),
    month: Number(month),
    day: Number(day),
    dateKey,
    hourKey: `${dateKey}T${hour}`,
  };
}

function toMondayDateKey(year: number, month: number, day: number): string {
  const utc = new Date(Date.UTC(year, month - 1, day));
  const offsetToMonday = (utc.getUTCDay() + 6) % 7;
  utc.setUTCDate(utc.getUTCDate() - offsetToMonday);
  const y = String(utc.getUTCFullYear()).padStart(4, "0");
  const m = String(utc.getUTCMonth() + 1).padStart(2, "0");
  const d = String(utc.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function toBucketKey(parts: LocalDateParts, granularity: TokenUsageBucketGranularity): string {
  switch (granularity) {
    case "hour":
      return parts.hourKey;
    case "day":
      return parts.dateKey;
    case "week":
      return toMondayDateKey(parts.year, parts.month, parts.day);
  }
}

function parseDateKeyToDayNumber(dateKey: string): number {
  const [y, m, d] = dateKey.split("-").map(Number);
  return Math.floor(Date.UTC(y!, m! - 1, d!) / 86_400_000);
}

function computeStreak(sortedDateKeys: readonly string[], todayDateKey: string): TokenUsageStreak {
  if (sortedDateKeys.length === 0) {
    return { currentDays: 0, longestDays: 0, activeDays: 0 };
  }

  let longest = 1;
  let run = 1;
  let prevDay = parseDateKeyToDayNumber(sortedDateKeys[0]!);

  for (let i = 1; i < sortedDateKeys.length; i += 1) {
    const day = parseDateKeyToDayNumber(sortedDateKeys[i]!);
    if (day === prevDay + 1) {
      run += 1;
      if (run > longest) longest = run;
    } else if (day > prevDay + 1) {
      run = 1;
    }
    prevDay = day;
  }

  const lastDate = sortedDateKeys[sortedDateKeys.length - 1]!;
  const todayDay = parseDateKeyToDayNumber(todayDateKey);
  const lastDay = parseDateKeyToDayNumber(lastDate);

  // Current streak counts if active today or yesterday (streak not yet broken today).
  let current = 0;
  if (todayDay - lastDay <= 1) {
    current = 1;
    let cursor = lastDay;
    for (let i = sortedDateKeys.length - 2; i >= 0; i -= 1) {
      const day = parseDateKeyToDayNumber(sortedDateKeys[i]!);
      if (day === cursor - 1) {
        current += 1;
        cursor = day;
      } else {
        break;
      }
    }
  }

  return {
    currentDays: current,
    longestDays: longest,
    activeDays: sortedDateKeys.length,
    lastActiveDate: lastDate,
  };
}

function getOrCreateTotals(map: Map<string, MutableTotals>, key: string): MutableTotals {
  let acc = map.get(key);
  if (!acc) {
    acc = createMutableTotals();
    map.set(key, acc);
  }
  return acc;
}

export function aggregateRows(
  rows: readonly TokenUsageRow[],
  query: TokenUsageQuery = {},
  now: number = Date.now(),
): TokenUsageAggregation {
  const tz = query.tz ?? (Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  const granularity: TokenUsageBucketGranularity = query.granularity ?? "day";
  const lowCacheThreshold = query.lowCacheHitThreshold ?? DEFAULT_LOW_CACHE_HIT_THRESHOLD;
  const lowCacheMinCalls = query.lowCacheHitMinCalls ?? DEFAULT_LOW_CACHE_HIT_MIN_CALLS;
  const formatter = createDateFormatter(tz);

  const overall = createMutableTotals();
  const timelineMap = new Map<string, MutableTotals>();
  const modelMap = new Map<
    string,
    { providerId: ModelProviderId; modelId: ModelId; totals: MutableTotals }
  >();
  const providerMap = new Map<string, MutableTotals>();
  const sourceMap = new Map<string, MutableTotals>();
  const sessionMap = new Map<string, MutableTotals>();
  const workspaceMap = new Map<string, MutableTotals>();
  const heatmapMap = new Map<
    string,
    { calls: number; processedTokens: number; costByCurrency: Record<string, number> }
  >();

  for (const row of rows) {
    const item = rowToAggregatable(row);
    addItemToTotals(overall, item);

    const parts = extractLocalParts(row.created_at, formatter);
    const bucketKey = toBucketKey(parts, granularity);
    addItemToTotals(getOrCreateTotals(timelineMap, bucketKey), item);

    const modelKey = `${row.provider_id}\0${row.model_id}`;
    let modelEntry = modelMap.get(modelKey);
    if (!modelEntry) {
      modelEntry = {
        providerId: brand<ModelProviderId>(row.provider_id),
        modelId: brand<ModelId>(row.model_id),
        totals: createMutableTotals(),
      };
      modelMap.set(modelKey, modelEntry);
    }
    addItemToTotals(modelEntry.totals, item);

    addItemToTotals(getOrCreateTotals(providerMap, row.provider_id), item);
    addItemToTotals(getOrCreateTotals(sourceMap, row.source_type), item);

    if (row.session_id !== null) {
      addItemToTotals(getOrCreateTotals(sessionMap, row.session_id), item);
    }
    if (row.workspace_id !== null) {
      addItemToTotals(getOrCreateTotals(workspaceMap, row.workspace_id), item);
    }

    let heat = heatmapMap.get(parts.dateKey);
    if (!heat) {
      heat = { calls: 0, processedTokens: 0, costByCurrency: {} };
      heatmapMap.set(parts.dateKey, heat);
    }
    heat.calls += 1;
    heat.processedTokens +=
      item.inputTokens +
      (item.cacheReadTokens ?? 0) +
      item.cacheWriteTokens +
      (item.outputTokens ?? 0);
    if (item.costAmount !== undefined && item.costCurrency !== undefined) {
      heat.costByCurrency[item.costCurrency] =
        (heat.costByCurrency[item.costCurrency] ?? 0) + item.costAmount;
    }
  }

  const timeline: TokenUsageTimeBucket[] = [...timelineMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([bucket, acc]) => ({ bucket, totals: finalizeTotals(acc) }));

  const byModel: TokenUsageModelGroup[] = [...modelMap.values()]
    .map(({ providerId, modelId, totals }) => ({
      providerId,
      modelId,
      totals: finalizeTotals(totals),
    }))
    .sort((a, b) => b.totals.processedTokens - a.totals.processedTokens);

  const byProvider: TokenUsageGroup<ModelProviderId>[] = [...providerMap.entries()]
    .map(([key, acc]) => ({ key: brand<ModelProviderId>(key), totals: finalizeTotals(acc) }))
    .sort((a, b) => b.totals.processedTokens - a.totals.processedTokens);

  const bySource: TokenUsageGroup<string>[] = [...sourceMap.entries()]
    .map(([key, acc]) => ({ key, totals: finalizeTotals(acc) }))
    .sort((a, b) => b.totals.processedTokens - a.totals.processedTokens);

  const bySession: TokenUsageGroup<SessionId>[] = [...sessionMap.entries()]
    .map(([key, acc]) => ({ key: brand<SessionId>(key), totals: finalizeTotals(acc) }))
    .sort((a, b) => b.totals.processedTokens - a.totals.processedTokens);

  const byWorkspace: TokenUsageGroup<WorkspaceId>[] = [...workspaceMap.entries()]
    .map(([key, acc]) => ({ key: brand<WorkspaceId>(key), totals: finalizeTotals(acc) }))
    .sort((a, b) => b.totals.processedTokens - a.totals.processedTokens);

  const sortedDateKeys = [...heatmapMap.keys()].sort((a, b) => a.localeCompare(b));
  const heatmap: TokenUsageDailyHeatmapEntry[] = sortedDateKeys.map((date) => {
    const entry = heatmapMap.get(date)!;
    return {
      date,
      calls: entry.calls,
      processedTokens: entry.processedTokens,
      costByCurrency: entry.costByCurrency,
    };
  });

  const todayDateKey = extractLocalParts(now, formatter).dateKey;
  const streak = computeStreak(sortedDateKeys, todayDateKey);

  const lowCacheHitModels: LowCacheHitModelDiagnostic[] = [];
  for (const { providerId, modelId, totals } of modelMap.values()) {
    if (totals.knownCacheCalls < lowCacheMinCalls || totals.knownCacheInputSum <= 0) continue;
    const rate = totals.knownCacheReadSum / totals.knownCacheInputSum;
    if (rate < lowCacheThreshold) {
      lowCacheHitModels.push({
        providerId,
        modelId,
        calls: totals.calls,
        knownCacheCalls: totals.knownCacheCalls,
        cacheHitRate: rate,
        totalInputTokens: totals.knownCacheInputSum,
        cacheReadTokens: totals.knownCacheReadSum,
      });
    }
  }
  lowCacheHitModels.sort((a, b) => a.cacheHitRate - b.cacheHitRate);

  return {
    totals: finalizeTotals(overall),
    timeline,
    byModel,
    byProvider,
    bySource,
    bySession,
    byWorkspace,
    heatmap,
    streak,
    lowCacheHitModels,
  };
}

function resolveSourceGroupKey(row: TokenUsageRow, sourceDepth?: number): string {
  if (sourceDepth === undefined) return row.source_type;
  const segments = row.source_path.split("/");
  if (segments.length === 0) return row.source_type;
  const index = Math.max(0, Math.min(sourceDepth, segments.length - 1));
  return segments[index] ?? row.source_type;
}

export function aggregateGroups(
  rows: readonly TokenUsageRow[],
  query: TokenUsageGroupQuery,
): readonly TokenUsageSlice[] {
  const dimensions: TokenUsageGroupDimension[] = [];
  for (const dim of query.groupBy) {
    if (!dimensions.includes(dim)) dimensions.push(dim);
  }

  const needsTimeBucket = dimensions.includes("timeBucket");
  const tz = query.tz ?? (Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  const granularity: TokenUsageBucketGranularity = query.granularity ?? "day";
  const formatter = needsTimeBucket ? createDateFormatter(tz) : undefined;

  const groups = new Map<
    string,
    {
      readonly key: Partial<Record<TokenUsageGroupDimension, string | null>>;
      readonly totals: MutableTotals;
    }
  >();

  for (const row of rows) {
    const item = rowToAggregatable(row);
    const key: Partial<Record<TokenUsageGroupDimension, string | null>> = {};
    const tuple: (string | null)[] = [];

    for (const dim of dimensions) {
      let value: string | null;
      switch (dim) {
        case "provider":
          value = row.provider_id;
          break;
        case "model":
          value = row.model_id;
          break;
        case "servedModel":
          value = row.served_model_id;
          break;
        case "workspace":
          value = row.workspace_id;
          break;
        case "rootSession":
          value = row.root_session_id;
          break;
        case "session":
          value = row.session_id;
          break;
        case "source":
          value = resolveSourceGroupKey(row, query.sourceDepth);
          break;
        case "timeBucket":
          value = toBucketKey(extractLocalParts(row.created_at, formatter!), granularity);
          break;
      }
      key[dim] = value;
      tuple.push(value);
    }

    const compositeKey = JSON.stringify(tuple);
    let entry = groups.get(compositeKey);
    if (!entry) {
      entry = { key, totals: createMutableTotals() };
      groups.set(compositeKey, entry);
    }
    addItemToTotals(entry.totals, item);
  }

  const slices: TokenUsageSlice[] = [...groups.values()].map(({ key, totals }) => ({
    key,
    totals: finalizeTotals(totals),
  }));

  if (needsTimeBucket) {
    slices.sort((a, b) => {
      const timeCmp = (a.key.timeBucket ?? "").localeCompare(b.key.timeBucket ?? "");
      if (timeCmp !== 0) return timeCmp;
      return b.totals.processedTokens - a.totals.processedTokens;
    });
  } else {
    slices.sort((a, b) => b.totals.processedTokens - a.totals.processedTokens);
  }

  return slices;
}

export function summarizeSessionRecords(
  sessionId: SessionId,
  records: readonly TokenUsageRecord[],
): SessionTokenUsageSummary {
  const overall = createMutableTotals();
  const modelMap = new Map<
    string,
    { providerId: ModelProviderId; modelId: ModelId; totals: MutableTotals }
  >();
  const sourceMap = new Map<string, MutableTotals>();
  let lastRecord: TokenUsageRecord | undefined;

  for (const record of records) {
    const item = recordToAggregatable(record);
    addItemToTotals(overall, item);

    const modelKey = `${record.providerId}\0${record.modelId}`;
    let modelEntry = modelMap.get(modelKey);
    if (!modelEntry) {
      modelEntry = {
        providerId: record.providerId,
        modelId: record.modelId,
        totals: createMutableTotals(),
      };
      modelMap.set(modelKey, modelEntry);
    }
    addItemToTotals(modelEntry.totals, item);
    addItemToTotals(getOrCreateTotals(sourceMap, record.sourceType), item);

    if (!lastRecord || record.createdAt >= lastRecord.createdAt) {
      lastRecord = record;
    }
  }

  return {
    sessionId,
    totals: finalizeTotals(overall),
    byModel: [...modelMap.values()]
      .map(({ providerId, modelId, totals }) => ({
        providerId,
        modelId,
        totals: finalizeTotals(totals),
      }))
      .sort((a, b) => b.totals.processedTokens - a.totals.processedTokens),
    bySource: [...sourceMap.entries()]
      .map(([key, acc]) => ({ key, totals: finalizeTotals(acc) }))
      .sort((a, b) => b.totals.processedTokens - a.totals.processedTokens),
    ...(lastRecord !== undefined ? { lastRecord } : {}),
  };
}

function usageTotalInputTokens(usage: LlmUsage): number {
  return (
    (usage.get(InputTokensField) ?? 0) +
    (usage.get(CacheReadTokensField) ?? 0) +
    (usage.get(CacheWriteTokensField) ?? 0)
  );
}

function usageCacheHitRate(usage: LlmUsage): number | undefined {
  const cacheRead = usage.get(CacheReadTokensField);
  if (cacheRead === undefined) return undefined;
  const totalInput = usageTotalInputTokens(usage);
  if (totalInput <= 0) return undefined;
  return cacheRead / totalInput;
}

export function detectCacheBusts(
  sessionId: SessionId,
  records: readonly TokenUsageRecord[],
): readonly CacheBustEvent[] {
  const ordered = [...records].sort((a, b) => a.createdAt - b.createdAt);
  const events: CacheBustEvent[] = [];
  const lastByModel = new Map<string, TokenUsageRecord>();

  for (const record of ordered) {
    if (record.status === "retried") continue;
    const currCacheRead = record.usage.get(CacheReadTokensField);
    if (currCacheRead === undefined) continue;
    const currTotalInput = usageTotalInputTokens(record.usage);
    if (currTotalInput <= 0) continue;

    const key = `${record.providerId}\0${record.modelId}`;
    const prev = lastByModel.get(key);
    lastByModel.set(key, record);

    if (!prev) continue;
    const prevCacheRead = prev.usage.get(CacheReadTokensField);
    if (prevCacheRead === undefined) continue;
    const prevHitRate = usageCacheHitRate(prev.usage);
    const currHitRate = usageCacheHitRate(record.usage);
    if (prevHitRate === undefined || currHitRate === undefined) continue;

    if (prevCacheRead < MIN_CACHE_BUST_PREV_TOKENS) continue;
    if (prevHitRate < MIN_CACHE_BUST_PREV_HIT_RATE) continue;

    const dropRatio = (prevCacheRead - currCacheRead) / prevCacheRead;
    if (
      dropRatio >= MIN_CACHE_BUST_DROP_RATIO &&
      prevHitRate - currHitRate >= MIN_CACHE_BUST_HIT_RATE_DROP
    ) {
      events.push({
        recordId: record.id,
        previousRecordId: prev.id,
        sessionId,
        providerId: record.providerId,
        modelId: record.modelId,
        previousCacheReadTokens: prevCacheRead,
        currentCacheReadTokens: currCacheRead,
        previousCacheHitRate: prevHitRate,
        currentCacheHitRate: currHitRate,
        dropRatio,
        createdAt: record.createdAt,
      });
    }
  }

  return events;
}
