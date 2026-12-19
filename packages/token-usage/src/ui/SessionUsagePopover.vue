<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: Hover, List, Button. Adaptation: Compact VS Code Classic session token usage popover with Own/Family toggle, cache bust warning, tabular breakdown, and analytics link. -->
<script setup lang="ts">
import { Notice } from "@harness/ui-components-base";
import { computed, ref, watch } from "vue";
import type { SessionTokenUsageSummaryDto } from "../contract.ts";
import type { CacheBustEvent } from "../types.ts";
import {
  formatCacheHitRate,
  formatCompactTokens,
  formatCostText,
  formatExactTokens,
  isLowCacheHit,
} from "./format.ts";

const props = defineProps<{
  readonly own?: SessionTokenUsageSummaryDto;
  readonly family?: SessionTokenUsageSummaryDto;
  readonly cacheBusts: readonly CacheBustEvent[];
}>();

const emit = defineEmits<{
  openAnalytics: [];
}>();

const hasFamily = computed(() => {
  const ownCalls = props.own?.totals.calls ?? 0;
  const familyCalls = props.family?.totals.calls ?? 0;
  return familyCalls > ownCalls;
});

const scopeMode = ref<"own" | "family">(
  (props.own?.totals.calls ?? 0) === 0 && (props.family?.totals.calls ?? 0) > 0 ? "family" : "own",
);

watch(
  [hasFamily, () => props.own?.totals.calls ?? 0],
  ([available, ownCalls]) => {
    if (!available && scopeMode.value === "family") {
      scopeMode.value = "own";
    } else if (available && ownCalls === 0) {
      scopeMode.value = "family";
    }
  },
);

const activeSummary = computed(() => {
  if (scopeMode.value === "family" && props.family) return props.family;
  return props.own ?? props.family;
});

const totals = computed(() => activeSummary.value?.totals);

const costText = computed(() => {
  if (!totals.value) return "—";
  return formatCostText(totals.value.costByCurrency, totals.value.unpricedCalls);
});

const cacheHitText = computed(() => formatCacheHitRate(totals.value?.cacheHitRate));

const lowCacheHit = computed(() => (totals.value ? isLowCacheHit(totals.value) : false));

const cacheReadText = computed(() => {
  const t = totals.value;
  if (!t) return "0";
  if (t.hasUnknownCacheRead && t.cacheReadTokens === 0) return "n/a";
  return formatExactTokens(t.cacheReadTokens);
});

const outputText = computed(() => {
  const t = totals.value;
  if (!t) return "0";
  if (t.hasUnknownOutput && t.outputTokens === 0) return "n/a";
  return formatExactTokens(t.outputTokens);
});

const reasoningNote = computed(() => {
  const t = totals.value;
  if (!t || t.reasoningTokens <= 0) return "";
  return `${formatCompactTokens(t.reasoningTokens)} reasoning`;
});

const cacheBustNotice = computed(() => {
  const count = props.cacheBusts.length;
  if (count === 0) return "";
  const latest = props.cacheBusts[count - 1];
  const dropPct = latest ? Math.round(latest.dropRatio * 100) : 0;
  const label = count === 1 ? "1 cache bust detected" : `${count} cache busts detected`;
  return dropPct > 0 ? `${label} (latest -${dropPct}%)` : label;
});
</script>

<template>
  <div class="session-usage-card">
    <div class="popover-header">
      <span class="popover-title">Session Usage</span>
      <div
        v-if="hasFamily"
        class="scope-toggle"
        role="group"
        aria-label="Session usage scope"
      >
        <button
          type="button"
          class="scope-btn"
          :class="{ active: scopeMode === 'own' }"
          :aria-pressed="scopeMode === 'own'"
          @click="scopeMode = 'own'"
        >
          Own
        </button>
        <button
          type="button"
          class="scope-btn"
          :class="{ active: scopeMode === 'family' }"
          :aria-pressed="scopeMode === 'family'"
          @click="scopeMode = 'family'"
        >
          Family
        </button>
      </div>
    </div>

    <div v-if="cacheBusts.length > 0" class="popover-notice">
      <Notice severity="warning" variant="inline">
        {{ cacheBustNotice }}
      </Notice>
    </div>

    <dl v-if="totals" class="metrics-list">
      <div class="metric-row">
        <dt class="metric-label">Cost</dt>
        <dd class="metric-value strong">{{ costText }}</dd>
      </div>
      <div class="metric-row">
        <dt class="metric-label">Cache Hit</dt>
        <dd class="metric-value" :class="{ warning: lowCacheHit }">{{ cacheHitText }}</dd>
      </div>
      <div class="metric-row">
        <dt class="metric-label">Input</dt>
        <dd class="metric-value">{{ formatExactTokens(totals.inputTokens) }}</dd>
      </div>
      <div class="metric-row">
        <dt class="metric-label">Cache Read</dt>
        <dd class="metric-value">{{ cacheReadText }}</dd>
      </div>
      <div v-if="totals.cacheWriteTokens > 0" class="metric-row">
        <dt class="metric-label">Cache Write</dt>
        <dd class="metric-value">{{ formatExactTokens(totals.cacheWriteTokens) }}</dd>
      </div>
      <div class="metric-row">
        <dt class="metric-label">Output</dt>
        <dd class="metric-value">
          <span>{{ outputText }}</span>
          <span v-if="reasoningNote" class="metric-note">({{ reasoningNote }})</span>
        </dd>
      </div>
      <div class="metric-row">
        <dt class="metric-label">Calls</dt>
        <dd class="metric-value">{{ formatExactTokens(totals.calls) }}</dd>
      </div>
    </dl>

    <div class="popover-footer">
      <button
        type="button"
        class="analytics-link"
        @click="emit('openAnalytics')"
      >
        Open Analytics
      </button>
    </div>
  </div>
</template>

<style scoped>
.session-usage-card {
  display: flex;
  flex-direction: column;
  width: 248px;
  color: var(--fg);
  font-size: 12px;
  line-height: 1.4;
}

.popover-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px;
  border-bottom: 1px solid var(--border);
}

.popover-title {
  font-size: 11px;
  font-weight: 600;
  color: var(--strong);
  letter-spacing: 0.01em;
}

.scope-toggle {
  display: inline-flex;
  align-items: center;
  padding: 1px;
  border-radius: 3px;
  background: var(--surface);
  border: 1px solid var(--border);
}

.scope-btn {
  height: 18px;
  padding: 0 6px;
  border: 0;
  border-radius: 2px;
  background: transparent;
  color: var(--muted);
  font-size: 11px;
  line-height: 1;
  cursor: pointer;
}

.scope-btn:hover {
  color: var(--fg);
}

.scope-btn.active {
  background: var(--active-selection);
  color: var(--strong);
  outline: 1px solid var(--selection-border);
  outline-offset: -1px;
}

.popover-notice {
  padding: 6px 8px 2px;
}

.metrics-list {
  margin: 0;
  padding: 4px 0;
  display: flex;
  flex-direction: column;
}

.metric-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  padding: 2.5px 8px;
}

.metric-label {
  color: var(--muted);
  font-size: 11.5px;
  white-space: nowrap;
}

.metric-value {
  margin: 0;
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  color: var(--fg);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
  text-align: right;
}

.metric-value.strong {
  color: var(--strong);
  font-weight: 600;
}

.metric-value.warning {
  color: var(--warning-fg);
}

.metric-note {
  color: var(--muted);
  font-size: 11px;
}

.popover-footer {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  padding: 5px 8px 4px;
  border-top: 1px solid var(--border);
}

.analytics-link {
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--accent);
  font-size: 11.5px;
  line-height: 1.4;
  cursor: pointer;
}

.analytics-link:hover {
  text-decoration: underline;
}
</style>
