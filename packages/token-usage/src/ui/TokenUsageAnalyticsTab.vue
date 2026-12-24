<script setup lang="ts">
import { brand } from "@harness/brand";
import type { ModelId, ModelProviderId } from "@harness/model";
import type { SessionId } from "@harness/session-manager/types";
import { useService } from "@harness/ui-di";
import { computed, ref, watch } from "vue";
import type {
  TokenUsageAggregationDto,
  TokenUsageRecordsPageDto,
  TokenUsageSliceDto,
} from "../contract.ts";
import type {
  TokenUsageDailyHeatmapEntry,
  TokenUsageGroupDimension,
  TokenUsageQuery,
  TokenUsageRecordFilter,
  TokenUsageTotals,
} from "../types.ts";
import {
  computeCostScore,
  formatCacheHitRate,
  formatCompactTokens,
  formatCostSummary,
  formatShortSessionId,
  getDayTimeRangeBounds,
  getGranularityForRange,
  getLocalTimeZone,
  getTimeRangeBounds,
  isLowCacheHit,
  type BreakdownChildRow,
  type BreakdownDimension,
  type BreakdownRow,
  type RequestsBaseFilter,
  type TrendSplitBy,
  type UsageChartLens,
  type UsageSortBasis,
  type UsageTimeRangePreset,
  type UsageTrendSeries,
} from "./format.ts";
import {
  UiTokenUsageService,
  type AnalyticsFocusRequest,
  type TokenUsageAnalyticsSection,
} from "./service.ts";
import UsageBreakdownTable from "./UsageBreakdownTable.vue";
import UsageHeatmap from "./UsageHeatmap.vue";
import UsageRequestsTable from "./UsageRequestsTable.vue";
import UsageTrendChart from "./UsageTrendChart.vue";

type BreadcrumbDim = "provider" | "model" | "source" | "session" | "day";

interface BreadcrumbItem {
  readonly dim: BreadcrumbDim;
  readonly value: string;
  readonly label: string;
}

const props = defineProps<{
  initialSessionId?: SessionId;
  initialSessionTitle?: string;
}>();

const tokenUsage = useService(UiTokenUsageService);
const localTz = getLocalTimeZone();

const section = ref<TokenUsageAnalyticsSection>("overview");
const range = ref<UsageTimeRangePreset>("7d");
const lens = ref<UsageChartLens>("cost");
const splitBy = ref<TrendSplitBy>("provider");
const sortBy = ref<UsageSortBasis>("cost");
const breadcrumbs = ref<BreadcrumbItem[]>([]);

const aggregation = ref<TokenUsageAggregationDto | null>(null);
const loadingAggregation = ref(false);

const trendBuckets = ref<readonly string[]>([]);
const trendSeries = ref<readonly UsageTrendSeries[]>([]);
const loadingTrend = ref(false);

const heatmapEntries = ref<readonly TokenUsageDailyHeatmapEntry[]>([]);

const sourceGroups = ref<readonly TokenUsageSliceDto[]>([]);
const sessionGroups = ref<readonly TokenUsageSliceDto[]>([]);
const expandedKeys = ref<Set<string>>(new Set());
const childrenCache = ref<Map<string, readonly BreakdownChildRow[]>>(new Map());
const loadingChildrenKeys = ref<Set<string>>(new Set());

let aggregationSeq = 0;
let trendSeq = 0;
let heatmapSeq = 0;
let breakdownSeq = 0;

const RANGE_OPTIONS: readonly { readonly id: UsageTimeRangePreset; readonly label: string }[] = [
  { id: "24h", label: "24h" },
  { id: "7d", label: "7d" },
  { id: "30d", label: "30d" },
  { id: "all", label: "All" },
];

const BREAKDOWN_NAV: readonly { readonly id: BreakdownDimension; readonly label: string }[] = [
  { id: "models", label: "Models" },
  { id: "providers", label: "Providers" },
  { id: "sources", label: "Sources" },
  { id: "sessions", label: "Sessions" },
];

const isBreakdownSection = computed(
  () =>
    section.value === "models" ||
    section.value === "providers" ||
    section.value === "sources" ||
    section.value === "sessions",
);

const activeBreakdownDim = computed<BreakdownDimension>(() =>
  isBreakdownSection.value ? (section.value as BreakdownDimension) : "models",
);

function buildNonTimeFilter(): Omit<TokenUsageQuery, "timeRange" | "tz" | "granularity"> {
  let providerId: ModelProviderId | undefined;
  let modelId: ModelId | undefined;
  let sourcePathPrefix: string | undefined;
  let rootSessionId: SessionId | undefined;

  for (const bc of breadcrumbs.value) {
    if (bc.dim === "provider") providerId = brand<ModelProviderId>(bc.value);
    else if (bc.dim === "model") modelId = brand<ModelId>(bc.value);
    else if (bc.dim === "source") sourcePathPrefix = bc.value;
    else if (bc.dim === "session") rootSessionId = brand<SessionId>(bc.value);
  }

  return {
    ...(providerId ? { providerId } : {}),
    ...(modelId ? { modelId } : {}),
    ...(sourcePathPrefix ? { sourcePathPrefix } : {}),
    ...(rootSessionId ? { rootSessionId } : {}),
  };
}

const activeTimeRange = computed(() => {
  const dayCrumb = breadcrumbs.value.find((b) => b.dim === "day");
  if (dayCrumb) return getDayTimeRangeBounds(dayCrumb.value);
  return getTimeRangeBounds(range.value);
});

const activeQueryFilter = computed<TokenUsageQuery>(() => ({
  ...buildNonTimeFilter(),
  ...(activeTimeRange.value ? { timeRange: activeTimeRange.value } : {}),
  tz: localTz,
  granularity: getGranularityForRange(range.value),
}));

const recordBaseFilter = computed<RequestsBaseFilter>(() => ({
  ...buildNonTimeFilter(),
  ...(activeTimeRange.value ? { timeRange: activeTimeRange.value } : {}),
}));

const totals = computed<TokenUsageTotals | undefined>(() => aggregation.value?.totals);

const formattedSpend = computed(() => {
  if (!totals.value) return { text: "—", unpricedOnly: false, hasUnpricedTail: false };
  return formatCostSummary(totals.value.costByCurrency, totals.value.unpricedCalls);
});

const lowCacheHit = computed(() => (totals.value ? isLowCacheHit(totals.value) : false));

function pushBreadcrumb(dim: BreadcrumbDim, value: string, label: string) {
  const next = [...breadcrumbs.value];
  const idx = next.findIndex((b) => b.dim === dim);
  if (idx >= 0) next.splice(idx, 1, { dim, value, label });
  else next.push({ dim, value, label });
  breadcrumbs.value = next;
}

function sliceBreadcrumbs(index: number) {
  breadcrumbs.value = index < 0 ? [] : breadcrumbs.value.slice(0, index + 1);
}

function applyFocusRequest(req: AnalyticsFocusRequest) {
  const next: BreadcrumbItem[] = [];
  if (req.providerId) {
    next.push({ dim: "provider", value: req.providerId, label: req.providerId });
  }
  if (req.modelId) {
    next.push({ dim: "model", value: req.modelId, label: req.modelId });
  }
  if (req.sourceType) {
    next.push({
      dim: "source",
      value: req.sourceType,
      label: req.sourceLabel ?? req.sourceType,
    });
  }
  if (req.sessionId) {
    next.push({
      dim: "session",
      value: req.sessionId,
      label: req.sessionTitle || formatShortSessionId(req.sessionId),
    });
  }
  if (req.day) {
    next.push({ dim: "day", value: req.day, label: req.day });
  }
  if (next.length > 0) {
    breadcrumbs.value = next;
  }
  if (req.section) {
    section.value = req.section;
  }
}

function metricValueOf(t: TokenUsageTotals): number {
  return lens.value === "cost" ? computeCostScore(t.costByCurrency) : t.processedTokens;
}

async function refreshAggregation() {
  const seq = ++aggregationSeq;
  loadingAggregation.value = true;
  try {
    const result = await tokenUsage.query(activeQueryFilter.value);
    if (seq !== aggregationSeq) return;
    aggregation.value = result;
  } catch {
    if (seq !== aggregationSeq) return;
    aggregation.value = null;
  } finally {
    if (seq === aggregationSeq) {
      loadingAggregation.value = false;
    }
  }
}

async function refreshTrend() {
  const seq = ++trendSeq;
  loadingTrend.value = true;
  try {
    const groupBy: TokenUsageGroupDimension[] =
      splitBy.value === "none" ? ["timeBucket"] : ["timeBucket", splitBy.value];
    const slices = await tokenUsage.queryGroups({
      ...activeQueryFilter.value,
      groupBy,
      ...(splitBy.value === "source" ? { sourceDepth: 1 } : {}),
    });
    if (seq !== trendSeq) return;

    const bucketSet = new Set<string>();
    const seriesMap = new Map<
      string,
      { key: string; label: string; total: number; byBucket: Map<string, number> }
    >();

    for (const slice of slices) {
      const bucket = slice.key.timeBucket;
      if (!bucket) continue;
      bucketSet.add(bucket);

      let seriesKey = "total";
      let seriesLabel = "Total";
      if (splitBy.value !== "none") {
        const raw = slice.key[splitBy.value];
        seriesKey = raw ?? "__none__";
        seriesLabel = slice.label ?? raw ?? "(none)";
      }

      let entry = seriesMap.get(seriesKey);
      if (!entry) {
        entry = { key: seriesKey, label: seriesLabel, total: 0, byBucket: new Map() };
        seriesMap.set(seriesKey, entry);
      }
      const val = metricValueOf(slice.totals);
      entry.total += val;
      entry.byBucket.set(bucket, (entry.byBucket.get(bucket) ?? 0) + val);
    }

    const orderedBuckets = [...bucketSet].sort();
    const topSeries = [...seriesMap.values()]
      .sort((a, b) => b.total - a.total)
      .slice(0, 4)
      .map<UsageTrendSeries>((entry) => ({
        key: entry.key,
        label: entry.label,
        total: entry.total,
        values: orderedBuckets.map((b) => entry.byBucket.get(b) ?? 0),
      }));

    trendBuckets.value = orderedBuckets;
    trendSeries.value = topSeries;
  } catch {
    if (seq !== trendSeq) return;
    trendBuckets.value = [];
    trendSeries.value = [];
  } finally {
    if (seq === trendSeq) {
      loadingTrend.value = false;
    }
  }
}

async function refreshHeatmap() {
  const seq = ++heatmapSeq;
  try {
    const now = Date.now();
    const from = now - 53 * 7 * 86_400_000;
    const result = await tokenUsage.query({
      ...buildNonTimeFilter(),
      timeRange: { from, to: now },
      tz: localTz,
      granularity: "day",
    });
    if (seq !== heatmapSeq) return;
    heatmapEntries.value = result.heatmap;
  } catch {
    if (seq !== heatmapSeq) return;
    heatmapEntries.value = [];
  }
}

async function refreshBreakdownGroups() {
  const dim = section.value;
  if (dim !== "sources" && dim !== "sessions") return;
  const seq = ++breakdownSeq;
  try {
    if (dim === "sources") {
      const slices = await tokenUsage.queryGroups({
        ...activeQueryFilter.value,
        groupBy: ["source"],
        sourceDepth: 1,
      });
      if (seq !== breakdownSeq) return;
      sourceGroups.value = slices;
    } else {
      const slices = await tokenUsage.queryGroups({
        ...activeQueryFilter.value,
        groupBy: ["rootSession"],
      });
      if (seq !== breakdownSeq) return;
      sessionGroups.value = slices;
    }
  } catch {
    if (seq !== breakdownSeq) return;
    if (dim === "sources") sourceGroups.value = [];
    else sessionGroups.value = [];
  }
}

const breakdownRows = computed<readonly BreakdownRow[]>(() => {
  const agg = aggregation.value;
  const dim = activeBreakdownDim.value;

  if (dim === "models") {
    if (!agg) return [];
    return agg.byModel.map<BreakdownRow>((item) => ({
      key: `${item.providerId}\0${item.modelId}`,
      filterValue: item.modelId,
      label: item.modelId,
      sublabel: item.providerId,
      totals: item.totals,
      expandable: false,
    }));
  }

  if (dim === "providers") {
    if (!agg) return [];
    return agg.byProvider.map<BreakdownRow>((item) => {
      const cacheKey = `providers:${item.key}`;
      return {
        key: item.key,
        filterValue: item.key,
        label: item.key,
        totals: item.totals,
        expandable: true,
        children: childrenCache.value.get(cacheKey),
        loadingChildren: loadingChildrenKeys.value.has(cacheKey),
      };
    });
  }

  if (dim === "sources") {
    const slices = sourceGroups.value;
    if (slices.length > 0) {
      return slices.map<BreakdownRow>((slice) => {
        const key = slice.key.source ?? "__none__";
        const cacheKey = `sources:${key}`;
        return {
          key,
          filterValue: key === "__none__" ? "" : key,
          label: slice.label ?? (key === "__none__" ? "(none)" : key),
          totals: slice.totals,
          expandable: key !== "__none__",
          children: childrenCache.value.get(cacheKey),
          loadingChildren: loadingChildrenKeys.value.has(cacheKey),
        };
      });
    }
    if (!agg) return [];
    return agg.bySource.map<BreakdownRow>((item) => {
      const cacheKey = `sources:${item.key}`;
      return {
        key: item.key,
        filterValue: item.key,
        label: item.label || item.key,
        totals: item.totals,
        expandable: true,
        children: childrenCache.value.get(cacheKey),
        loadingChildren: loadingChildrenKeys.value.has(cacheKey),
      };
    });
  }

  // sessions
  const slices = sessionGroups.value;
  if (slices.length > 0) {
    return slices.map<BreakdownRow>((slice) => {
      const key = slice.key.rootSession ?? "__none__";
      const cacheKey = `sessions:${key}`;
      return {
        key,
        filterValue: key === "__none__" ? "" : key,
        label:
          key === "__none__"
            ? "(none)"
            : slice.label || formatShortSessionId(key),
        totals: slice.totals,
        expandable: key !== "__none__",
        children: childrenCache.value.get(cacheKey),
        loadingChildren: loadingChildrenKeys.value.has(cacheKey),
      };
    });
  }
  if (!agg) return [];
  return agg.bySession.map<BreakdownRow>((item) => {
    const cacheKey = `sessions:${item.key}`;
    return {
      key: item.key,
      filterValue: item.key,
      label: item.title || formatShortSessionId(item.key),
      totals: item.totals,
      expandable: true,
      children: childrenCache.value.get(cacheKey),
      loadingChildren: loadingChildrenKeys.value.has(cacheKey),
    };
  });
});

async function loadChildrenForRow(dim: BreakdownDimension, row: BreakdownRow) {
  const cacheKey = `${dim}:${row.key}`;
  if (childrenCache.value.has(cacheKey) || loadingChildrenKeys.value.has(cacheKey)) return;

  const nextLoading = new Set(loadingChildrenKeys.value);
  nextLoading.add(cacheKey);
  loadingChildrenKeys.value = nextLoading;

  try {
    let children: BreakdownChildRow[] = [];

    if (dim === "providers") {
      const slices = await tokenUsage.queryGroups({
        ...activeQueryFilter.value,
        providerId: brand<ModelProviderId>(row.filterValue),
        groupBy: ["model"],
      });
      children = slices
        .filter((s) => Boolean(s.key.model))
        .map((s) => ({
          key: s.key.model!,
          label: s.key.model!,
          totals: s.totals,
        }));
    } else if (dim === "sources") {
      const slices = await tokenUsage.queryGroups({
        ...activeQueryFilter.value,
        sourcePathPrefix: row.filterValue,
        groupBy: ["source"],
        sourceDepth: 2,
      });
      children = slices
        .filter((s) => s.key.source && s.key.source !== row.filterValue)
        .map((s) => ({
          key: s.key.source!,
          label: s.label ?? s.key.source!,
          totals: s.totals,
        }));
    } else if (dim === "sessions") {
      const subSessions = await tokenUsage.queryGroups({
        ...activeQueryFilter.value,
        rootSessionId: brand<SessionId>(row.filterValue),
        groupBy: ["session"],
      });
      const childSessions = subSessions.filter(
        (s) => s.key.session && s.key.session !== row.filterValue,
      );
      if (childSessions.length > 0) {
        children = childSessions.map((s) => ({
          key: `session:${s.key.session!}`,
          label: s.label || formatShortSessionId(s.key.session!),
          totals: s.totals,
        }));
      } else {
        const sourceSlices = await tokenUsage.queryGroups({
          ...activeQueryFilter.value,
          rootSessionId: brand<SessionId>(row.filterValue),
          groupBy: ["source"],
          sourceDepth: 1,
        });
        children = sourceSlices
          .filter((s) => Boolean(s.key.source))
          .map((s) => ({
            key: `source:${s.key.source!}`,
            label: s.label ?? s.key.source!,
            totals: s.totals,
          }));
      }
    }

    const nextCache = new Map(childrenCache.value);
    nextCache.set(cacheKey, children);
    childrenCache.value = nextCache;
  } catch {
    const nextCache = new Map(childrenCache.value);
    nextCache.set(cacheKey, []);
    childrenCache.value = nextCache;
  } finally {
    const doneLoading = new Set(loadingChildrenKeys.value);
    doneLoading.delete(cacheKey);
    loadingChildrenKeys.value = doneLoading;
  }
}

function onToggleExpand(row: BreakdownRow) {
  const next = new Set(expandedKeys.value);
  if (next.has(row.key)) {
    next.delete(row.key);
  } else {
    next.add(row.key);
    void loadChildrenForRow(activeBreakdownDim.value, row);
  }
  expandedKeys.value = next;
}

function onDrillDown(row: BreakdownRow) {
  if (!row.filterValue) return;
  const dim = activeBreakdownDim.value;
  const bcDim: BreadcrumbDim =
    dim === "models"
      ? "model"
      : dim === "providers"
        ? "provider"
        : dim === "sources"
          ? "source"
          : "session";
  pushBreadcrumb(bcDim, row.filterValue, row.label);
}

function onSelectTrendSeries(series: UsageTrendSeries) {
  if (splitBy.value === "none" || series.key === "__none__") return;
  pushBreadcrumb(splitBy.value, series.key, series.label);
}

function onViewDayRequests(day: string) {
  pushBreadcrumb("day", day, day);
  section.value = "requests";
}

function loadRequestsPage(filter: TokenUsageRecordFilter): Promise<TokenUsageRecordsPageDto> {
  return tokenUsage.queryRecordsPage(filter);
}

// Initialize from optional props or pending focus from SessionUsagePopover
if (props.initialSessionId) {
  applyFocusRequest({
    sessionId: props.initialSessionId,
    sessionTitle: props.initialSessionTitle,
  });
}

watch(
  () => tokenUsage.pendingFocus.value,
  (pending) => {
    if (!pending) return;
    const req = tokenUsage.consumePendingFocus();
    if (req) applyFocusRequest(req);
  },
  { immediate: true },
);

// Clear expanded tree state when filter or section changes
watch([activeQueryFilter, section], () => {
  expandedKeys.value = new Set();
  childrenCache.value = new Map();
  loadingChildrenKeys.value = new Set();
});

// Fetch aggregation whenever range/breadcrumbs change (for Overview + Breakdowns)
watch(
  [activeQueryFilter, section],
  () => {
    if (section.value !== "requests") {
      void refreshAggregation();
    }
    if (section.value === "sources" || section.value === "sessions") {
      void refreshBreakdownGroups();
    }
  },
  { immediate: true },
);

// Fetch trend chart series only when on Overview
watch(
  [activeQueryFilter, splitBy, lens, section],
  () => {
    if (section.value === "overview") {
      void refreshTrend();
    }
  },
  { immediate: true },
);

// Fetch 53-week heatmap when non-time filters change (only on Overview)
watch(
  [() => JSON.stringify(buildNonTimeFilter()), section],
  () => {
    if (section.value === "overview") {
      void refreshHeatmap();
    }
  },
  { immediate: true },
);
</script>

<template>
  <div class="usage-tab">
    <header class="usage-topbar">
      <nav class="breadcrumbs" aria-label="Usage filter breadcrumbs">
        <button
          type="button"
          class="bc-item"
          :class="{ current: breadcrumbs.length === 0 }"
          @click="sliceBreadcrumbs(-1)"
        >
          Token Usage
        </button>
        <template v-for="(bc, idx) in breadcrumbs" :key="`${bc.dim}:${bc.value}`">
          <span class="bc-sep">/</span>
          <button
            type="button"
            class="bc-item"
            :class="{ current: idx === breadcrumbs.length - 1 }"
            :title="bc.label"
            @click="sliceBreadcrumbs(idx)"
          >
            {{ bc.label }}
          </button>
        </template>
      </nav>

      <div class="range-group" role="group" aria-label="Time range">
        <button
          v-for="(opt, idx) in RANGE_OPTIONS"
          :key="opt.id"
          type="button"
          class="range-btn"
          :class="{ active: range === opt.id, 'with-sep': idx > 0 }"
          :aria-pressed="range === opt.id"
          @click="range = opt.id"
        >
          {{ opt.label }}
        </button>
      </div>
    </header>

    <div class="usage-body">
      <aside class="usage-nav" aria-label="Token Usage sections">
        <button
          type="button"
          class="nav-btn"
          :aria-pressed="section === 'overview'"
          @click="section = 'overview'"
        >
          Overview
        </button>

        <div class="nav-divider" />

        <button
          v-for="item in BREAKDOWN_NAV"
          :key="item.id"
          type="button"
          class="nav-btn"
          :aria-pressed="section === item.id"
          @click="section = item.id"
        >
          {{ item.label }}
        </button>

        <div class="nav-divider" />

        <button
          type="button"
          class="nav-btn"
          :aria-pressed="section === 'requests'"
          @click="section = 'requests'"
        >
          Requests
        </button>
      </aside>

      <main class="usage-main">
        <div v-if="section === 'overview'" class="overview-stack">
          <section class="kpi-strip">
            <div class="kpi-cell">
              <div class="kpi-label">Spend</div>
              <div class="kpi-value">
                <span v-if="formattedSpend.unpricedOnly" class="unpriced-label">unpriced</span>
                <template v-else>
                  {{ formattedSpend.text }}<span
                    v-if="formattedSpend.hasUnpricedTail"
                    class="unpriced-plus"
                  >+</span>
                </template>
              </div>
            </div>

            <div class="kpi-cell">
              <div class="kpi-label">Tokens</div>
              <div class="kpi-value">
                {{ totals ? formatCompactTokens(totals.processedTokens) : "—" }}
              </div>
            </div>

            <div class="kpi-cell">
              <div class="kpi-label">Cache Hit</div>
              <div class="kpi-value" :class="{ 'low-hit': lowCacheHit }">
                {{ totals ? formatCacheHitRate(totals.cacheHitRate) : "—" }}
              </div>
            </div>

            <div class="kpi-cell">
              <div class="kpi-label">Calls</div>
              <div class="kpi-value">
                {{ totals ? totals.calls : "—" }}
              </div>
            </div>
          </section>

          <UsageTrendChart
            v-model:lens="lens"
            v-model:split-by="splitBy"
            :buckets="trendBuckets"
            :series="trendSeries"
            :loading="loadingTrend"
            @select-series="onSelectTrendSeries"
          />

          <UsageHeatmap
            :entries="heatmapEntries"
            :lens="lens"
            @view-day-requests="onViewDayRequests"
          />
        </div>

        <UsageBreakdownTable
          v-else-if="isBreakdownSection"
          v-model:sort-by="sortBy"
          :dimension="activeBreakdownDim"
          :rows="breakdownRows"
          :expanded-keys="expandedKeys"
          :loading="loadingAggregation"
          @toggle-expand="onToggleExpand"
          @drill-down="onDrillDown"
        />

        <UsageRequestsTable
          v-else-if="section === 'requests'"
          :base-filter="recordBaseFilter"
          :load-page="loadRequestsPage"
        />
      </main>
    </div>
  </div>
</template>

<style scoped>
.usage-tab {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  height: 100%;
  min-width: 0;
  background: var(--bg);
  color: var(--fg);
  font-size: 13px;
  line-height: 1.4;
  overflow: hidden;
}

.usage-topbar {
  height: 36px;
  padding: 0 20px;
  border-bottom: 1px solid var(--border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  font-size: 12px;
  flex-shrink: 0;
}

.breadcrumbs {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  overflow: hidden;
}

.bc-sep {
  color: var(--muted);
  flex-shrink: 0;
}

.bc-item {
  padding: 0;
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--muted);
  font-weight: 400;
}

.bc-item:hover {
  color: var(--fg);
}

.bc-item.current {
  color: var(--strong);
  font-weight: 600;
}

.range-group {
  display: inline-flex;
  border: 1px solid var(--border);
  border-radius: 2px;
  overflow: hidden;
  font-size: 11px;
  flex-shrink: 0;
}

.range-btn {
  height: 22px;
  padding: 0 8px;
  color: var(--muted);
  background: transparent;
}

.range-btn.with-sep {
  border-left: 1px solid var(--border);
}

.range-btn:hover:not(.active) {
  color: var(--fg);
}

.range-btn.active {
  background: var(--button);
  color: var(--button-fg, white);
}

.usage-body {
  display: flex;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.usage-nav {
  width: 156px;
  flex-shrink: 0;
  border-right: 1px solid var(--border);
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 13px;
  user-select: none;
  overflow-y: auto;
}

.nav-btn {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: flex-start;
  height: 22px;
  line-height: 22px;
  padding: 0 8px;
  border-radius: 0;
  background: transparent;
  color: var(--fg);
  opacity: 0.72;
  text-align: left;
  font-weight: 400;
  white-space: nowrap;
}

.nav-btn:hover {
  background: transparent;
  color: var(--strong);
  opacity: 1;
}

.nav-btn:focus-visible {
  outline: 1px solid var(--selection-border);
  outline-offset: -1px;
}

.nav-btn[aria-pressed="true"] {
  background: transparent;
  color: var(--strong);
  font-weight: 700;
  opacity: 1;
}

.nav-divider {
  margin: 6px 8px;
  height: 1px;
  background: var(--border);
  flex-shrink: 0;
}

.usage-main {
  flex: 1;
  min-width: 0;
  overflow-y: auto;
}

.overview-stack > :not(:first-child) {
  border-top: 1px solid var(--border);
}

.kpi-strip {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
}

.kpi-cell {
  padding: 12px 20px;
}

.kpi-cell:not(:first-child) {
  border-left: 1px solid var(--border);
}

.kpi-label {
  font-size: 11px;
  color: var(--muted);
}

.kpi-value {
  margin-top: 2px;
  font-size: 14px;
  font-weight: 600;
  color: var(--strong);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.kpi-value.low-hit {
  color: var(--red);
}

.unpriced-label {
  color: var(--muted);
  text-decoration: underline;
  text-decoration-style: dotted;
  text-underline-offset: 2px;
}

.unpriced-plus {
  color: var(--warning-fg);
}

@media (max-width: 680px) {
  .usage-body {
    flex-direction: column;
  }

  .usage-nav {
    width: auto;
    flex-direction: row;
    border-right: 0;
    border-bottom: 1px solid var(--border);
    overflow-x: auto;
  }

  .nav-divider {
    display: none;
  }

  .kpi-strip {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .kpi-cell:nth-child(3) {
    border-left: 0;
  }

  .kpi-cell:nth-child(n + 3) {
    border-top: 1px solid var(--border);
  }
}
</style>
