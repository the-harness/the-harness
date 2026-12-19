<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from "vue";
import type { TokenUsageDailyHeatmapEntry } from "../types.ts";
import {
  formatCompactTokens,
  formatCostText,
  formatHeatmapDate,
  type UsageChartLens,
} from "./format.ts";

interface HeatmapCell {
  readonly day: string;
  readonly isFuture: boolean;
  readonly level: number;
  readonly calls: number;
  readonly tokens: number;
  readonly costText: string;
}

const props = defineProps<{
  entries: readonly TokenUsageDailyHeatmapEntry[];
  lens: UsageChartLens;
}>();

const emit = defineEmits<{
  viewDayRequests: [day: string];
}>();

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

const LEVELS = [
  "color-mix(in srgb, var(--fg) 7%, transparent)",
  "color-mix(in srgb, var(--accent) 22%, transparent)",
  "color-mix(in srgb, var(--accent) 45%, transparent)",
  "color-mix(in srgb, var(--accent) 72%, transparent)",
  "var(--accent)",
] as const;

function toYmd(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function getLocalTodayUtc(): Date {
  const now = new Date();
  return new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
}

const gridData = computed(() => {
  const entryByDay = new Map<string, TokenUsageDailyHeatmapEntry>();
  let maxTokens = 0;
  for (const entry of props.entries) {
    entryByDay.set(entry.date, entry);
    if (entry.processedTokens > maxTokens) {
      maxTokens = entry.processedTokens;
    }
  }

  const today = getLocalTodayUtc();
  const endSat = new Date(today.getTime() + (6 - today.getUTCDay()) * 86_400_000);
  const startSun = new Date(endSat.getTime() - (53 * 7 - 1) * 86_400_000);

  const months: string[] = [];
  let lastMonth = -1;
  let lastLabelCol = -4;
  for (let w = 0; w < 53; w++) {
    const weekSun = new Date(startSun.getTime() + w * 7 * 86_400_000);
    const m = weekSun.getUTCMonth();
    if (m !== lastMonth && w - lastLabelCol >= 3) {
      months.push(MONTHS[m]!);
      lastMonth = m;
      lastLabelCol = w;
    } else {
      months.push("");
    }
  }

  const cells: HeatmapCell[] = [];
  const totalCells = 53 * 7;
  for (let i = 0; i < totalCells; i++) {
    const d = new Date(startSun.getTime() + i * 86_400_000);
    const isFuture = d.getTime() > today.getTime();
    const day = toYmd(d);
    const entry = entryByDay.get(day);
    const calls = entry?.calls ?? 0;
    const tokens = entry?.processedTokens ?? 0;
    let level = 0;
    if (!isFuture && calls > 0) {
      if (maxTokens <= 0) {
        level = 1;
      } else {
        const ratio = tokens / maxTokens;
        if (ratio <= 0.15) level = 1;
        else if (ratio <= 0.4) level = 2;
        else if (ratio <= 0.72) level = 3;
        else level = 4;
      }
    }
    cells.push({
      day,
      isFuture,
      level,
      calls,
      tokens,
      costText: entry ? formatCostText(entry.costByCurrency) : "—",
    });
  }

  return { months, cells };
});

const hoverEl = ref<HTMLElement>();
const activeCell = ref<HeatmapCell | null>(null);
const pinned = ref(false);
const hoverStyle = ref<{ left: string; top: string }>({ left: "0px", top: "0px" });
let hideTimer: ReturnType<typeof setTimeout> | undefined;

const hoverDateLabel = computed(() =>
  activeCell.value ? formatHeatmapDate(activeCell.value.day) : "",
);

const hoverSummaryLabel = computed(() => {
  const cell = activeCell.value;
  if (!cell) return "";
  if (cell.calls === 0) return "No usage";
  const tokensStr = `${formatCompactTokens(cell.tokens)} tokens`;
  const callsStr = `${cell.calls} ${cell.calls === 1 ? "call" : "calls"}`;
  const parts =
    props.lens === "cost"
      ? [cell.costText, tokensStr, callsStr]
      : [tokensStr, cell.costText, callsStr];
  return parts.join(" · ");
});

function clearHideTimer() {
  if (hideTimer !== undefined) {
    clearTimeout(hideTimer);
    hideTimer = undefined;
  }
}

function hideHover() {
  clearHideTimer();
  activeCell.value = null;
  pinned.value = false;
}

function scheduleHideHover() {
  if (pinned.value) return;
  clearHideTimer();
  hideTimer = setTimeout(() => {
    if (!pinned.value) hideHover();
  }, 100);
}

async function showHover(anchor: HTMLElement, cell: HeatmapCell) {
  clearHideTimer();
  activeCell.value = cell;
  await nextTick();
  const pop = hoverEl.value;
  if (!pop) return;
  const rect = anchor.getBoundingClientRect();
  const popW = pop.offsetWidth;
  const popH = pop.offsetHeight;
  const left = Math.min(
    Math.max(8, rect.left + rect.width / 2 - popW / 2),
    window.innerWidth - popW - 8,
  );
  const top = Math.max(8, rect.top - popH - 6);
  hoverStyle.value = { left: `${left}px`, top: `${top}px` };
}

function onCellEnter(event: MouseEvent, cell: HeatmapCell) {
  if (cell.isFuture || pinned.value) return;
  void showHover(event.currentTarget as HTMLElement, cell);
}

function onCellLeave() {
  scheduleHideHover();
}

function onCellClick(event: MouseEvent, cell: HeatmapCell) {
  if (cell.isFuture) return;
  event.stopPropagation();
  if (pinned.value && activeCell.value?.day === cell.day) {
    hideHover();
  } else {
    pinned.value = true;
    void showHover(event.currentTarget as HTMLElement, cell);
  }
}

function onViewRequests() {
  if (!activeCell.value) return;
  const day = activeCell.value.day;
  hideHover();
  emit("viewDayRequests", day);
}

function onDocumentClick(event: MouseEvent) {
  if (!activeCell.value) return;
  const target = event.target as Node | null;
  if (hoverEl.value && target && hoverEl.value.contains(target)) return;
  hideHover();
}

function onDocumentKeydown(event: KeyboardEvent) {
  if (event.key === "Escape" && activeCell.value) {
    hideHover();
  }
}

onMounted(() => {
  document.addEventListener("click", onDocumentClick);
  document.addEventListener("keydown", onDocumentKeydown);
});

onBeforeUnmount(() => {
  clearHideTimer();
  document.removeEventListener("click", onDocumentClick);
  document.removeEventListener("keydown", onDocumentKeydown);
});
</script>

<template>
  <section class="heatmap-section">
    <div class="heatmap-title">Activity</div>

    <div class="heatmap-body">
      <div class="heatmap-months">
        <span />
        <span
          v-for="(label, idx) in gridData.months"
          :key="idx"
          class="heatmap-month-label"
        >
          {{ label }}
        </span>
      </div>

      <div class="heatmap-matrix-row">
        <div class="heatmap-weekdays">
          <span />
          <span>Mon</span>
          <span />
          <span>Wed</span>
          <span />
          <span>Fri</span>
          <span />
        </div>

        <div class="heatmap-grid">
          <button
            v-for="cell in gridData.cells"
            :key="cell.day"
            type="button"
            class="heatmap-cell"
            :class="{
              future: cell.isFuture,
              pinned: pinned && activeCell?.day === cell.day,
            }"
            :style="cell.isFuture ? undefined : { backgroundColor: LEVELS[cell.level] }"
            :disabled="cell.isFuture"
            :aria-label="`${cell.day}: ${cell.calls} calls`"
            @mouseenter="onCellEnter($event, cell)"
            @mouseleave="onCellLeave"
            @click="onCellClick($event, cell)"
          />
        </div>
      </div>

      <div class="heatmap-legend">
        <span class="legend-caption">Less</span>
        <span class="legend-swatches">
          <span
            v-for="(bg, idx) in LEVELS"
            :key="idx"
            class="legend-swatch"
            :style="{ backgroundColor: bg }"
          />
        </span>
        <span class="legend-caption">More</span>
      </div>
    </div>

    <Teleport to="body">
      <div
        v-if="activeCell"
        ref="hoverEl"
        class="usage-heatmap-hover monaco-hover"
        :style="hoverStyle"
        @mouseenter="clearHideTimer"
        @mouseleave="scheduleHideHover"
      >
        <div class="hover-content">
          <div class="hover-date">{{ hoverDateLabel }}</div>
          <div class="hover-summary">{{ hoverSummaryLabel }}</div>
        </div>
        <div v-if="activeCell.calls > 0" class="hover-row status-bar">
          <button type="button" class="hover-link" @click="onViewRequests">
            View Requests
          </button>
        </div>
      </div>
    </Teleport>
  </section>
</template>

<style scoped>
.heatmap-section {
  padding: 14px 20px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.heatmap-title {
  font-size: 11px;
  color: var(--muted);
  text-transform: uppercase;
  letter-spacing: 0.04em;
  font-weight: 600;
}

.heatmap-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.heatmap-months {
  display: grid;
  grid-template-columns: 28px repeat(53, minmax(0, 1fr));
  align-items: end;
  column-gap: 2px;
  font-size: 11px;
  color: var(--muted);
  user-select: none;
}

.heatmap-month-label {
  line-height: 1;
  overflow: visible;
  white-space: nowrap;
}

.heatmap-matrix-row {
  display: grid;
  grid-template-columns: 26px 1fr;
  column-gap: 6px;
}

.heatmap-weekdays {
  display: grid;
  grid-template-rows: repeat(7, 1fr);
  row-gap: 2px;
  font-size: 11px;
  color: var(--muted);
  line-height: 1;
  align-items: center;
  user-select: none;
}

.heatmap-grid {
  display: grid;
  grid-template-rows: repeat(7, 1fr);
  grid-auto-flow: column;
  grid-template-columns: repeat(53, minmax(0, 1fr));
  gap: 2px;
  width: 100%;
}

.heatmap-cell {
  aspect-ratio: 1 / 1;
  width: 100%;
  padding: 0;
  border-radius: 2px;
  border: 0;
}

.heatmap-cell:not(.future):hover,
.heatmap-cell.pinned {
  outline: 1px solid var(--fg);
  outline-offset: 0;
}

.heatmap-cell.future {
  pointer-events: none;
  opacity: 0;
}

.heatmap-legend {
  display: flex;
  justify-content: flex-end;
  align-items: center;
  gap: 4px;
  padding-top: 2px;
  font-size: 11px;
  color: var(--muted);
  user-select: none;
}

.legend-caption {
  padding: 0 2px;
}

.legend-swatches {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}

.legend-swatch {
  width: 10px;
  height: 10px;
  border-radius: 2px;
  display: inline-block;
}
</style>

<style>
.usage-heatmap-hover.monaco-hover {
  position: fixed;
  z-index: 1600;
  border-radius: 3px;
  border: 1px solid var(--border);
  background: var(--raised);
  box-shadow: 0 4px 14px var(--shadow);
  font-size: 12px;
  line-height: 18px;
  overflow: hidden;
  color: var(--fg);
}

.usage-heatmap-hover.monaco-hover .hover-content {
  padding: 6px 10px;
  white-space: nowrap;
}

.usage-heatmap-hover.monaco-hover .hover-date {
  font-weight: 600;
  color: var(--strong);
}

.usage-heatmap-hover.monaco-hover .hover-summary {
  color: var(--muted);
  font-variant-numeric: tabular-nums;
}

.usage-heatmap-hover.monaco-hover .hover-row.status-bar {
  height: 22px;
  line-height: 22px;
  padding: 0 10px;
  border-top: 1px solid var(--border);
  background: var(--surface);
  display: flex;
  align-items: center;
}

.usage-heatmap-hover.monaco-hover .hover-link {
  font-size: 12px;
  color: var(--accent);
  padding: 0;
  background: transparent;
  border: 0;
  cursor: pointer;
}

.usage-heatmap-hover.monaco-hover .hover-link:hover {
  text-decoration: underline;
}
</style>
