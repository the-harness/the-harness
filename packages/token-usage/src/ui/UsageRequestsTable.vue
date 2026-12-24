<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { TokenUsageRecordDto, TokenUsageRecordsPageDto } from "../contract.ts";
import type {
  TokenUsageRecordCursor,
  TokenUsageRecordFilter,
  TokenUsageRecordStatus,
} from "../types.ts";
import {
  formatCacheHitRate,
  formatCompactTokens,
  formatCurrency,
  formatExactTokens,
  formatRequestTime,
  type RequestsBaseFilter,
} from "./format.ts";

const PAGE_SIZE = 50;
const SEARCH_DEBOUNCE_MS = 200;

const props = defineProps<{
  baseFilter: RequestsBaseFilter;
  loadPage: (filter: TokenUsageRecordFilter) => Promise<TokenUsageRecordsPageDto>;
}>();

const searchInput = ref("");
const debouncedSearch = ref("");
const statusFilter = ref<"" | TokenUsageRecordStatus>("");
const records = ref<readonly TokenUsageRecordDto[]>([]);
const nextCursor = ref<TokenUsageRecordCursor | undefined>(undefined);
const hasMore = ref(false);
const loading = ref(false);
const loadingMore = ref(false);
const loadError = ref<string | null>(null);
const expandedId = ref<string | null>(null);
const sentinelEl = ref<HTMLElement | null>(null);

let requestSeq = 0;
let searchTimer: ReturnType<typeof setTimeout> | undefined;
let observer: IntersectionObserver | undefined;

const countLabel = computed(() => {
  const n = records.value.length;
  if (loading.value && n === 0) return "";
  return hasMore.value ? `${n}+` : String(n);
});

function buildFilter(cursor?: TokenUsageRecordCursor): TokenUsageRecordFilter {
  const trimmed = debouncedSearch.value.trim();
  return {
    ...props.baseFilter,
    ...(statusFilter.value ? { statuses: [statusFilter.value] } : {}),
    ...(trimmed ? { search: trimmed } : {}),
    ...(cursor ? { cursor } : {}),
    limit: PAGE_SIZE,
    order: "desc",
  };
}

async function fetchFirstPage() {
  const seq = ++requestSeq;
  loading.value = true;
  loadingMore.value = false;
  loadError.value = null;
  expandedId.value = null;

  try {
    const page = await props.loadPage(buildFilter());
    if (seq !== requestSeq) return;
    records.value = page.records;
    nextCursor.value = page.nextCursor;
    hasMore.value = page.hasMore;
  } catch (error) {
    if (seq !== requestSeq) return;
    records.value = [];
    nextCursor.value = undefined;
    hasMore.value = false;
    loadError.value = error instanceof Error ? error.message : "Failed to load requests";
  } finally {
    if (seq === requestSeq) {
      loading.value = false;
    }
  }
}

async function fetchNextPage() {
  if (loading.value || loadingMore.value || !hasMore.value || !nextCursor.value) return;
  const seq = requestSeq;
  loadingMore.value = true;

  try {
    const page = await props.loadPage(buildFilter(nextCursor.value));
    if (seq !== requestSeq) return;
    records.value = [...records.value, ...page.records];
    nextCursor.value = page.nextCursor;
    hasMore.value = page.hasMore;
  } catch (error) {
    if (seq !== requestSeq) return;
    loadError.value = error instanceof Error ? error.message : "Failed to load more requests";
  } finally {
    if (seq === requestSeq) {
      loadingMore.value = false;
    }
  }
}

function processedTokensOf(record: TokenUsageRecordDto): number {
  const u = record.usage;
  return (
    u.inputTokens +
    (u.cacheReadTokens ?? 0) +
    (u.cacheWriteTokens ?? 0) +
    (u.outputTokens ?? 0)
  );
}

function cacheHitOf(record: TokenUsageRecordDto): string {
  const u = record.usage;
  if (u.cacheReadTokens === undefined) return "—";
  const prompt = u.inputTokens + u.cacheReadTokens + (u.cacheWriteTokens ?? 0);
  if (prompt <= 0) return "—";
  return formatCacheHitRate(u.cacheReadTokens / prompt);
}

function statusClassOf(status: TokenUsageRecordStatus): string {
  if (status === "retried") return "status-retried";
  if (status === "failed") return "status-failed";
  return "status-muted";
}

function toggleExpand(id: string) {
  expandedId.value = expandedId.value === id ? null : id;
}

watch(searchInput, (value) => {
  if (searchTimer !== undefined) clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    debouncedSearch.value = value;
  }, SEARCH_DEBOUNCE_MS);
});

watch(
  [() => props.baseFilter, debouncedSearch, statusFilter],
  () => {
    void fetchFirstPage();
  },
  { immediate: true, deep: true },
);

onMounted(() => {
  if (typeof IntersectionObserver === "undefined") return;
  observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        void fetchNextPage();
      }
    },
    { rootMargin: "200px" },
  );
  if (sentinelEl.value) {
    observer.observe(sentinelEl.value);
  }
});

watch(sentinelEl, (el, prev) => {
  if (!observer) return;
  if (prev) observer.unobserve(prev);
  if (el) observer.observe(el);
});

onBeforeUnmount(() => {
  requestSeq++;
  if (searchTimer !== undefined) clearTimeout(searchTimer);
  observer?.disconnect();
});
</script>

<template>
  <div class="requests-root">
    <div class="requests-toolbar">
      <div class="toolbar-controls">
        <input
          v-model="searchInput"
          type="text"
          placeholder="Filter..."
          aria-label="Filter requests"
          class="filter-input"
        />
        <select
          v-model="statusFilter"
          aria-label="Filter by status"
          class="status-select"
        >
          <option value="">All</option>
          <option value="completed">completed</option>
          <option value="retried">retried</option>
          <option value="failed">failed</option>
        </select>
      </div>
      <span class="req-count">{{ countLabel }}</span>
    </div>

    <div class="table-wrap">
      <table class="vs-table">
        <colgroup>
          <col style="width: 96px" />
          <col />
          <col style="width: 132px" />
          <col style="width: 82px" />
          <col style="width: 78px" />
          <col style="width: 66px" />
          <col style="width: 96px" />
        </colgroup>
        <thead>
          <tr class="vs-header-row">
            <th>Time</th>
            <th>Model</th>
            <th>Source</th>
            <th>Status</th>
            <th class="col-num">Tokens</th>
            <th class="col-num">Cache</th>
            <th class="col-num">Cost</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="loadError" class="vs-empty-row">
            <td colspan="7" class="error-text">{{ loadError }}</td>
          </tr>
          <tr v-else-if="records.length === 0" class="vs-empty-row">
            <td colspan="7">{{ loading ? "Loading..." : "No matching requests" }}</td>
          </tr>

          <template v-for="(record, idx) in records" :key="record.id">
            <tr
              class="vs-row"
              :class="{
                'vs-row-odd': idx % 2 === 1 && expandedId !== record.id,
                'vs-row-selected': expandedId === record.id,
              }"
              @click="toggleExpand(record.id)"
            >
              <td class="cell-time">{{ formatRequestTime(record.createdAt) }}</td>
              <td class="cell-model" :title="`${record.modelId} (${record.providerId})`">
                <span class="model-name">{{ record.modelId }}</span>
                <span class="provider-name">{{ record.providerId }}</span>
              </td>
              <td class="cell-source" :title="record.sourceLabel || record.sourceType">
                {{ record.sourceLabel || record.sourceType }}
              </td>
              <td class="cell-status" :class="statusClassOf(record.status)">
                {{ record.status }}
              </td>
              <td class="cell-num">{{ formatCompactTokens(processedTokensOf(record)) }}</td>
              <td class="cell-num muted">{{ cacheHitOf(record) }}</td>
              <td class="cell-num cell-cost">
                <template v-if="record.cost">
                  {{ formatCurrency(record.cost.amount, record.cost.currency) }}
                </template>
                <span v-else class="muted">unpriced</span>
              </td>
            </tr>

            <tr v-if="expandedId === record.id" class="vs-detail-row">
              <td colspan="7" class="detail-cell">
                <div class="detail-inner">
                  <span>in={{ formatExactTokens(record.usage.inputTokens) }}</span>
                  <span>cacheRead={{ record.usage.cacheReadTokens === undefined ? "n/a" : formatExactTokens(record.usage.cacheReadTokens) }}</span>
                  <span>cacheWrite={{ formatExactTokens(record.usage.cacheWriteTokens ?? 0) }}</span>
                  <span>out={{ record.usage.outputTokens === undefined ? "n/a" : formatExactTokens(record.usage.outputTokens) }}</span>
                  <span>reasoning={{ record.usage.reasoningTokens === undefined ? "n/a" : formatExactTokens(record.usage.reasoningTokens) }}</span>
                </div>
              </td>
            </tr>
          </template>
        </tbody>
      </table>

      <div ref="sentinelEl" class="scroll-sentinel">
        <span v-if="loadingMore" class="loading-more">Loading more...</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.requests-root {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.requests-toolbar {
  padding: 8px 10px;
  border-bottom: 1px solid var(--border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
}

.toolbar-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.filter-input {
  height: 24px;
  width: 208px;
  padding: 0 8px;
  border-radius: 2px;
  border: 1px solid var(--border);
  background: var(--input);
  color: var(--fg);
  font-size: 12px;
}

.filter-input:focus {
  outline: none;
  border-color: var(--selection-border);
}

.status-select {
  height: 24px;
  padding: 0 6px;
  border-radius: 2px;
  border: 1px solid var(--border);
  background: var(--input);
  color: var(--fg);
  font-size: 12px;
  line-height: 22px;
}

.status-select:focus {
  outline: none;
  border-color: var(--selection-border);
}

.req-count {
  font-size: 11px;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.table-wrap {
  overflow-x: auto;
}

.vs-table {
  width: 100%;
  min-width: 680px;
  table-layout: fixed;
  border-collapse: collapse;
  font-size: 13px;
  user-select: none;
}

.vs-header-row {
  height: 24px;
  border-bottom: 1px solid var(--border);
  background: var(--bg);
  color: var(--strong);
  text-align: left;
  font-size: 13px;
}

.vs-header-row th {
  padding: 0 10px;
  font-weight: 600;
  white-space: nowrap;
  vertical-align: middle;
}

.vs-header-row th.col-num {
  text-align: right;
}

.vs-row {
  height: 22px;
  line-height: 22px;
  cursor: pointer;
  color: var(--fg);
}

.vs-row-odd {
  background-color: color-mix(in srgb, var(--fg) 3%, transparent);
}

.vs-row:hover {
  background-color: var(--hover);
}

.vs-row-selected,
.vs-row-selected:hover {
  background-color: var(--active-selection);
  color: var(--fg);
  outline: 1px solid var(--selection-border);
  outline-offset: -1px;
}

.vs-row td {
  padding: 0 10px;
  vertical-align: middle;
  white-space: nowrap;
}

.cell-time {
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}

.cell-model {
  overflow: hidden;
  text-overflow: ellipsis;
}

.provider-name {
  margin-left: 6px;
  font-size: 12px;
  color: var(--muted);
}

.cell-source {
  color: var(--muted);
  overflow: hidden;
  text-overflow: ellipsis;
}

.status-muted {
  color: var(--muted);
}

.status-retried {
  color: var(--warning-fg);
}

.status-failed {
  color: var(--red);
}

.cell-num {
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.cell-cost {
  overflow: hidden;
  text-overflow: ellipsis;
}

.muted {
  color: var(--muted);
}

.vs-detail-row {
  background: var(--surface);
  color: var(--muted);
  font-size: 12px;
  font-family: "SFMono-Regular", Consolas, "Liberation Mono", monospace;
  font-variant-numeric: tabular-nums;
  user-select: text;
  -webkit-user-select: text;
}

.detail-cell {
  padding: 4px 10px;
}

.detail-inner {
  display: flex;
  flex-wrap: wrap;
  gap: 14px;
}

.vs-empty-row td {
  padding: 20px 10px;
  text-align: center;
  font-size: 12px;
  color: var(--muted);
}

.error-text {
  color: var(--red);
  user-select: text;
  -webkit-user-select: text;
}

.scroll-sentinel {
  min-height: 16px;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 6px 0;
}

.loading-more {
  font-size: 11px;
  color: var(--muted);
}
</style>
