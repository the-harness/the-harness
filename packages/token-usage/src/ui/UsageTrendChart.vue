<script setup lang="ts">
import { computed } from "vue";
import {
  formatCompactTokens,
  type TrendSplitBy,
  type UsageChartLens,
  type UsageTrendSeries,
} from "./format.ts";

const props = defineProps<{
  lens: UsageChartLens;
  splitBy: TrendSplitBy;
  buckets: readonly string[];
  series: readonly UsageTrendSeries[];
  loading?: boolean;
}>();

const emit = defineEmits<{
  "update:lens": [lens: UsageChartLens];
  "update:splitBy": [splitBy: TrendSplitBy];
  selectSeries: [series: UsageTrendSeries];
}>();

const SERIES_COLORS = [
  "var(--accent)",
  "var(--green)",
  "var(--modified)",
  "var(--red)",
] as const;

const WIDTH = 720;
const HEIGHT = 176;
const PAD_L = 44;
const PAD_R = 6;
const PAD_T = 8;
const PAD_B = 20;
const PLOT_W = WIDTH - PAD_L - PAD_R;
const PLOT_H = HEIGHT - PAD_T - PAD_B;

const totalSum = computed(() => {
  const sum = props.series.reduce((acc, item) => acc + item.total, 0);
  return sum > 0 ? sum : 1;
});

const maxY = computed(() => {
  let peak = 0;
  for (const s of props.series) {
    for (const v of s.values) {
      if (v > peak) peak = v;
    }
  }
  return Math.max(props.lens === "cost" ? 0.01 : 1, peak) * 1.15;
});

const hasData = computed(() =>
  props.buckets.length > 0 && props.series.some((s) => s.total > 0),
);

function xOf(index: number): number {
  const count = props.buckets.length;
  if (count <= 1) return PAD_L + PLOT_W / 2;
  return PAD_L + (index / (count - 1)) * PLOT_W;
}

function yOf(value: number): number {
  return PAD_T + PLOT_H - (value / maxY.value) * PLOT_H;
}

function formatYAxis(value: number): string {
  if (props.lens === "cost") {
    if (value >= 10) return `$${Math.round(value)}`;
    if (value >= 0.01 || value === 0) return `$${value.toFixed(2)}`;
    return `$${value.toFixed(3)}`;
  }
  return formatCompactTokens(value);
}

function formatBucketLabel(bucket: string): string {
  // Hourly ISO-ish bucket: YYYY-MM-DDTHH or YYYY-MM-DD HH:00
  const hourMatch = /(\d{2}):\d{2}/.exec(bucket) ?? /T(\d{2})/.exec(bucket);
  if (hourMatch) return `${hourMatch[1]}:00`;
  // Daily bucket: YYYY-MM-DD
  const dayMatch = /^\d{4}-(\d{2}-\d{2})$/.exec(bucket);
  if (dayMatch) return dayMatch[1]!;
  return bucket;
}

function buildSmoothPath(values: readonly number[]): string {
  if (values.length === 0) return "";
  if (values.length === 1) {
    const y = yOf(values[0]!);
    return `M ${PAD_L} ${y} L ${WIDTH - PAD_R} ${y}`;
  }
  let d = `M ${xOf(0)} ${yOf(values[0]!)}`;
  for (let i = 0; i < values.length - 1; i++) {
    const x1 = xOf(i);
    const y1 = yOf(values[i]!);
    const x2 = xOf(i + 1);
    const y2 = yOf(values[i + 1]!);
    const cx = (x1 + x2) / 2;
    d += ` C ${cx} ${y1}, ${cx} ${y2}, ${x2} ${y2}`;
  }
  return d;
}

function buildAreaPath(values: readonly number[]): string {
  const line = buildSmoothPath(values);
  if (!line) return "";
  const bottom = PAD_T + PLOT_H;
  if (values.length === 1) {
    return `${line} L ${WIDTH - PAD_R} ${bottom} L ${PAD_L} ${bottom} Z`;
  }
  return `${line} L ${xOf(values.length - 1)} ${bottom} L ${xOf(0)} ${bottom} Z`;
}

const yTicks = computed(() => [0, 0.5, 1].map((t) => maxY.value * t));

const xAxisTicks = computed(() => {
  const n = props.buckets.length;
  if (n === 0) return [];
  if (n === 1) {
    return [{ index: 0, x: xOf(0), anchor: "middle" as const, label: formatBucketLabel(props.buckets[0]!) }];
  }
  const indices = n === 2 ? [0, 1] : [0, Math.floor((n - 1) / 2), n - 1];
  return indices.map((index, pos) => ({
    index,
    x: xOf(index),
    anchor: (pos === 0 ? "start" : pos === indices.length - 1 ? "end" : "middle") as "start" | "middle" | "end",
    label: formatBucketLabel(props.buckets[index]!),
  }));
});

const renderedSeries = computed(() =>
  props.series.map((s, idx) => ({
    ...s,
    color: SERIES_COLORS[idx % SERIES_COLORS.length]!,
    pct: Math.round((s.total / totalSum.value) * 100),
    linePath: buildSmoothPath(s.values),
    areaPath: buildAreaPath(s.values),
  })),
);

function onLensChange(event: Event) {
  const value = (event.target as HTMLSelectElement).value as UsageChartLens;
  emit("update:lens", value);
}

function onSplitChange(event: Event) {
  const value = (event.target as HTMLSelectElement).value as TrendSplitBy;
  emit("update:splitBy", value);
}
</script>

<template>
  <section class="trend-section">
    <div class="trend-header">
      <div class="trend-legend">
        <button
          v-for="item in renderedSeries"
          :key="item.key"
          type="button"
          class="legend-item"
          :class="{ interactive: splitBy !== 'none' }"
          :disabled="splitBy === 'none'"
          @click="splitBy !== 'none' && emit('selectSeries', item)"
        >
          <span class="legend-swatch" :style="{ background: item.color }" />
          <span class="legend-label">{{ item.label }}</span>
          <span class="legend-pct">{{ item.pct }}%</span>
        </button>
      </div>

      <div class="trend-controls">
        <select
          class="trend-select"
          aria-label="Chart metric"
          :value="lens"
          @change="onLensChange"
        >
          <option value="cost">Cost</option>
          <option value="tokens">Tokens</option>
        </select>
        <select
          class="trend-select"
          aria-label="Chart series breakdown"
          :value="splitBy"
          @change="onSplitChange"
        >
          <option value="none">Total</option>
          <option value="provider">By Provider</option>
          <option value="model">By Model</option>
          <option value="source">By Source</option>
        </select>
      </div>
    </div>

    <div class="chart-wrap">
      <div v-if="!hasData" class="chart-empty">
        {{ loading ? "Loading..." : "No usage data in this range" }}
      </div>
      <svg
        v-else
        :viewBox="`0 0 ${WIDTH} ${HEIGHT}`"
        class="chart-svg"
        preserveAspectRatio="none"
      >
        <g v-for="(tick, idx) in yTicks" :key="idx">
          <line
            :x1="PAD_L"
            :y1="yOf(tick)"
            :x2="WIDTH - PAD_R"
            :y2="yOf(tick)"
            stroke="var(--border)"
            :stroke-dasharray="tick === 0 ? undefined : '2,3'"
          />
          <text
            :x="PAD_L - 8"
            :y="yOf(tick) + 3"
            text-anchor="end"
            fill="var(--muted)"
            font-size="10"
            class="tabular-nums"
          >
            {{ formatYAxis(tick) }}
          </text>
        </g>

        <g v-for="item in renderedSeries" :key="item.key">
          <path :d="item.areaPath" :fill="item.color" fill-opacity="0.08" />
          <path :d="item.linePath" fill="none" :stroke="item.color" stroke-width="1.5" />
        </g>

        <text
          v-for="tick in xAxisTicks"
          :key="tick.index"
          :x="tick.x"
          :y="HEIGHT - 4"
          :text-anchor="tick.anchor"
          fill="var(--muted)"
          font-size="10"
          class="tabular-nums"
        >
          {{ tick.label }}
        </text>
      </svg>
    </div>
  </section>
</template>

<style scoped>
.trend-section {
  padding: 16px 20px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.trend-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.trend-legend {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  column-gap: 16px;
  row-gap: 4px;
  font-size: 12px;
  min-height: 22px;
}

.legend-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0;
  color: var(--fg);
  font-size: 12px;
  cursor: default;
}

.legend-item:disabled {
  opacity: 1;
}

.legend-item.interactive {
  cursor: pointer;
}

.legend-item.interactive:hover {
  color: var(--accent);
}

.legend-swatch {
  width: 8px;
  height: 8px;
  border-radius: 1px;
  flex-shrink: 0;
}

.legend-pct {
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}

.trend-controls {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.trend-select {
  height: 22px;
  padding: 0 6px;
  border-radius: 2px;
  border: 1px solid var(--border);
  background: var(--input);
  color: var(--fg);
  font-size: 11px;
  line-height: 20px;
}

.trend-select:focus {
  outline: none;
  border-color: var(--selection-border);
}

.chart-wrap {
  width: 100%;
  height: 176px;
  position: relative;
}

.chart-svg {
  width: 100%;
  height: 100%;
  display: block;
}

.chart-empty {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  color: var(--muted);
}

.tabular-nums {
  font-variant-numeric: tabular-nums;
}
</style>
