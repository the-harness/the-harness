<script setup lang="ts">
import { computed, ref } from "vue";
import type { TokenUsageTotals } from "../types.ts";
import {
  computeTotalsScore,
  formatCacheHitRate,
  formatCompactTokens,
  formatCostSummary,
  isLowCacheHit,
  type BreakdownChildRow,
  type BreakdownDimension,
  type BreakdownRow,
  type UsageSortBasis,
} from "./format.ts";

interface FlatDisplayRow {
  readonly id: string;
  readonly isChild: boolean;
  readonly isLoadingRow?: boolean;
  readonly parent: BreakdownRow;
  readonly child?: BreakdownChildRow;
  readonly parityOdd: boolean;
}

const props = defineProps<{
  dimension: BreakdownDimension;
  rows: readonly BreakdownRow[];
  sortBy: UsageSortBasis;
  expandedKeys: ReadonlySet<string>;
  loading?: boolean;
}>();

const emit = defineEmits<{
  "update:sortBy": [basis: UsageSortBasis];
  toggleExpand: [row: BreakdownRow];
  drillDown: [row: BreakdownRow];
}>();

const selectedRowId = ref<string | null>(null);

const DIMENSION_LABELS: Readonly<Record<BreakdownDimension, string>> = {
  models: "Model",
  providers: "Provider",
  sources: "Source",
  sessions: "Session",
};

const hasTree = computed(() => props.dimension !== "models");
const columnHeader = computed(() => DIMENSION_LABELS[props.dimension]);

const sortedRows = computed(() =>
  [...props.rows].sort(
    (a, b) => computeTotalsScore(b.totals, props.sortBy) - computeTotalsScore(a.totals, props.sortBy),
  ),
);

const maxScore = computed(() => {
  let max = 0.0001;
  for (const row of sortedRows.value) {
    const s = computeTotalsScore(row.totals, props.sortBy);
    if (s > max) max = s;
  }
  return max;
});

const totalScore = computed(() => {
  let sum = 0;
  for (const row of sortedRows.value) {
    sum += computeTotalsScore(row.totals, props.sortBy);
  }
  return sum > 0 ? sum : 1;
});

const displayRows = computed<readonly FlatDisplayRow[]>(() => {
  const result: FlatDisplayRow[] = [];
  let rowIndex = 0;

  for (const row of sortedRows.value) {
    const id = `${props.dimension}:${row.key}`;
    result.push({
      id,
      isChild: false,
      parent: row,
      parityOdd: rowIndex % 2 === 1,
    });
    rowIndex++;

    if (hasTree.value && row.expandable && props.expandedKeys.has(row.key)) {
      const children = row.children ?? [];
      if (row.loadingChildren && children.length === 0) {
        result.push({
          id: `${id}/__loading__`,
          isChild: true,
          isLoadingRow: true,
          parent: row,
          parityOdd: rowIndex % 2 === 1,
        });
        rowIndex++;
      } else {
        const sortedChildren = [...children].sort(
          (a, b) =>
            computeTotalsScore(b.totals, props.sortBy) -
            computeTotalsScore(a.totals, props.sortBy),
        );
        for (const child of sortedChildren) {
          result.push({
            id: `${id}/${child.key}`,
            isChild: true,
            parent: row,
            child,
            parityOdd: rowIndex % 2 === 1,
          });
          rowIndex++;
        }
      }
    }
  }

  return result;
});

function pctOf(totals: TokenUsageTotals): number {
  return Math.round((computeTotalsScore(totals, props.sortBy) / totalScore.value) * 100);
}

function barWidthOf(totals: TokenUsageTotals): number {
  return Math.max(2, Math.round((computeTotalsScore(totals, props.sortBy) / maxScore.value) * 100));
}

function onParentClick(row: BreakdownRow, rowId: string) {
  selectedRowId.value = rowId;
  if (hasTree.value && row.expandable) {
    emit("toggleExpand", row);
  }
}

function onParentDblClick(row: BreakdownRow) {
  if (row.filterValue) {
    emit("drillDown", row);
  }
}

function onChildClick(rowId: string) {
  selectedRowId.value = rowId;
}

function sortLabel(basis: UsageSortBasis, title: string): string {
  return props.sortBy === basis ? `${title} ↓` : title;
}
</script>

<template>
  <div class="breakdown-wrap">
    <table class="vs-table">
      <colgroup>
        <col />
        <col style="width: 116px" />
        <col style="width: 84px" />
        <col style="width: 72px" />
        <col style="width: 60px" />
        <col style="width: 132px" />
      </colgroup>
      <thead>
        <tr class="vs-header-row">
          <th class="col-name">{{ columnHeader }}</th>
          <th class="col-share">Share</th>
          <th class="col-num sortable" @click="emit('update:sortBy', 'tokens')">
            {{ sortLabel("tokens", "Tokens") }}
          </th>
          <th class="col-num">Cache</th>
          <th class="col-num sortable" @click="emit('update:sortBy', 'calls')">
            {{ sortLabel("calls", "Calls") }}
          </th>
          <th class="col-num sortable" @click="emit('update:sortBy', 'cost')">
            {{ sortLabel("cost", "Cost") }}
          </th>
        </tr>
      </thead>
      <tbody>
        <tr v-if="displayRows.length === 0" class="vs-empty-row">
          <td colspan="6">{{ loading ? "Loading..." : "No usage records in this range" }}</td>
        </tr>

        <template v-for="item in displayRows" :key="item.id">
          <tr
            v-if="!item.isChild"
            class="vs-row"
            :class="{
              'vs-row-odd': item.parityOdd && selectedRowId !== item.id,
              'vs-row-selected': selectedRowId === item.id,
            }"
            @click="onParentClick(item.parent, item.id)"
            @dblclick="onParentDblClick(item.parent)"
          >
            <td class="cell-name">
              <div class="name-inner">
                <span
                  v-if="hasTree && item.parent.expandable"
                  class="twistie"
                  aria-hidden="true"
                >
                  <svg
                    v-if="expandedKeys.has(item.parent.key)"
                    class="chevron"
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.4"
                  >
                    <path d="M4 6l4 4 4-4" />
                  </svg>
                  <svg
                    v-else
                    class="chevron"
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.4"
                  >
                    <path d="M6 4l4 4-4 4" />
                  </svg>
                </span>
                <span v-else-if="hasTree" class="twistie-spacer" />
                <span class="label-text" :title="item.parent.label">
                  {{ item.parent.label }}<span
                    v-if="item.parent.sublabel"
                    class="sublabel"
                  >{{ item.parent.sublabel }}</span>
                </span>
              </div>
            </td>

            <td class="cell-share">
              <div class="share-inner">
                <div class="vs-bar-track">
                  <div
                    class="vs-bar-fill"
                    :style="{ width: `${barWidthOf(item.parent.totals)}%` }"
                  />
                </div>
                <span class="share-pct">{{ pctOf(item.parent.totals) }}%</span>
              </div>
            </td>

            <td class="cell-num">{{ formatCompactTokens(item.parent.totals.processedTokens) }}</td>

            <td
              class="cell-num"
              :class="isLowCacheHit(item.parent.totals) ? 'low-hit' : 'muted'"
            >
              {{ formatCacheHitRate(item.parent.totals.cacheHitRate) }}
            </td>

            <td class="cell-num muted">{{ item.parent.totals.calls }}</td>

            <td class="cell-num cell-cost">
              <template
                v-for="cost in [formatCostSummary(item.parent.totals.costByCurrency, item.parent.totals.unpricedCalls)]"
                :key="item.id"
              >
                <span v-if="cost.unpricedOnly" class="unpriced-label">unpriced</span>
                <template v-else>
                  {{ cost.text }}<span v-if="cost.hasUnpricedTail" class="unpriced-plus">+</span>
                </template>
              </template>
            </td>
          </tr>

          <tr
            v-else-if="item.isLoadingRow"
            class="vs-row"
            :class="{ 'vs-row-odd': item.parityOdd }"
          >
            <td colspan="6" class="cell-name">
              <div class="name-inner">
                <span class="indent-guide-slot"><span class="indent-guide" /></span>
                <span class="twistie-spacer" />
                <span class="muted">Loading...</span>
              </div>
            </td>
          </tr>

          <tr
            v-else-if="item.child"
            class="vs-row"
            :class="{
              'vs-row-odd': item.parityOdd && selectedRowId !== item.id,
              'vs-row-selected': selectedRowId === item.id,
            }"
            @click="onChildClick(item.id)"
          >
            <td class="cell-name">
              <div class="name-inner">
                <span class="indent-guide-slot"><span class="indent-guide" /></span>
                <span class="twistie-spacer" />
                <span class="label-text" :title="item.child.label">
                  {{ item.child.label }}<span
                    v-if="item.child.sublabel"
                    class="sublabel"
                  >{{ item.child.sublabel }}</span>
                </span>
              </div>
            </td>

            <td class="cell-share">
              <div class="share-inner">
                <div class="vs-bar-track">
                  <div
                    class="vs-bar-fill child-fill"
                    :style="{ width: `${barWidthOf(item.child.totals)}%` }"
                  />
                </div>
                <span class="share-pct">{{ pctOf(item.child.totals) }}%</span>
              </div>
            </td>

            <td class="cell-num">{{ formatCompactTokens(item.child.totals.processedTokens) }}</td>

            <td
              class="cell-num"
              :class="isLowCacheHit(item.child.totals) ? 'low-hit' : 'muted'"
            >
              {{ formatCacheHitRate(item.child.totals.cacheHitRate) }}
            </td>

            <td class="cell-num muted">{{ item.child.totals.calls }}</td>

            <td class="cell-num cell-cost">
              <template
                v-for="cost in [formatCostSummary(item.child.totals.costByCurrency, item.child.totals.unpricedCalls)]"
                :key="item.id"
              >
                <span v-if="cost.unpricedOnly" class="unpriced-label">unpriced</span>
                <template v-else>
                  {{ cost.text }}<span v-if="cost.hasUnpricedTail" class="unpriced-plus">+</span>
                </template>
              </template>
            </td>
          </tr>
        </template>
      </tbody>
    </table>
  </div>
</template>

<style scoped>
.breakdown-wrap {
  overflow-x: auto;
}

.vs-table {
  width: 100%;
  min-width: 640px;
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

.vs-header-row th.sortable {
  cursor: pointer;
}

.vs-header-row th.sortable:hover {
  color: var(--accent);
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
}

.vs-empty-row td {
  padding: 20px 10px;
  text-align: center;
  font-size: 12px;
  color: var(--muted);
}

.name-inner {
  display: flex;
  align-items: center;
  min-width: 0;
  height: 22px;
}

.twistie {
  width: 16px;
  height: 22px;
  margin-right: 4px;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--muted);
}

.twistie-spacer {
  width: 16px;
  margin-right: 4px;
  flex-shrink: 0;
  display: inline-block;
}

.indent-guide-slot {
  width: 16px;
  height: 100%;
  margin-right: 4px;
  flex-shrink: 0;
  position: relative;
  display: inline-block;
}

.indent-guide {
  position: absolute;
  left: 7px;
  top: 0;
  bottom: 0;
  width: 1px;
  background: var(--tree-indent-guide-inactive);
}

.chevron {
  width: 14px;
  height: 14px;
}

.label-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sublabel {
  margin-left: 6px;
  font-size: 12px;
  color: var(--muted);
}

.share-inner {
  display: flex;
  align-items: center;
  gap: 8px;
}

.vs-bar-track {
  flex: 1;
  height: 3px;
  overflow: hidden;
  background-color: color-mix(in srgb, var(--fg) 10%, transparent);
}

.vs-bar-fill {
  height: 100%;
  background-color: var(--accent);
}

.vs-bar-fill.child-fill {
  opacity: 0.6;
}

.share-pct {
  width: 32px;
  text-align: right;
  font-size: 12px;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.cell-num {
  text-align: right;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.cell-cost {
  overflow: hidden;
  text-overflow: ellipsis;
}

.muted {
  color: var(--muted);
}

.low-hit {
  color: var(--red);
  font-weight: 500;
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
</style>
