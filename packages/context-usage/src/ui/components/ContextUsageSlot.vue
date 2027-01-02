<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: Hover, Toolbar, Button, ProgressBar. Adaptation: Classic VS Code hover-widget context usage meter in the chat composer toolbar with Reka UI popover and category breakdown. -->
<script setup lang="ts">
import { UiModelSelectionService } from "@harness/model-selection/ui";
import type { SessionId } from "@harness/session-manager/types";
import { useOptionalService, useScope } from "@harness/ui-di";
import { PopoverContent, PopoverPortal, PopoverRoot, PopoverTrigger } from "reka-ui";
import { computed, ref } from "vue";
import { UiContextUsageService } from "../service.ts";

const props = defineProps<{
  readonly sessionId?: SessionId;
}>();

const PALETTE = [
  "var(--accent)",
  "color-mix(in srgb, var(--accent) 52%, var(--red) 48%)",
  "var(--green)",
  "var(--warning-fg)",
  "var(--red)",
  "var(--muted)",
];

const diScope = useScope();
const modelSelection = useOptionalService(UiModelSelectionService);
const usage = computed(() => diScope.getOptional(UiContextUsageService)?.usage.value);
const contextWindow = computed(() => {
  const model = props.sessionId
    ? modelSelection?.forSession(props.sessionId).selectedModel.value
    : modelSelection?.selectedModel.value;
  return model?.contextWindow ?? 0;
});

const visible = computed(() => {
  const u = usage.value;
  return u !== undefined && u.total > 0;
});

const hasWindow = computed(() => contextWindow.value > 0);

const percent = computed(() => {
  const u = usage.value;
  if (!u || contextWindow.value <= 0) return null;
  return Math.min(100, Math.max(0, (u.total / contextWindow.value) * 100));
});

function formatPercent(value: number): string {
  if (value > 0 && value < 1) return "<1%";
  return `${Math.round(value)}%`;
}

const displayPercent = computed(() => {
  if (percent.value === null) return "";
  return formatPercent(percent.value);
});

const severity = computed<"normal" | "warning" | "error">(() => {
  if (percent.value === null) return "normal";
  if (percent.value >= 90) return "error";
  if (percent.value >= 80) return "warning";
  return "normal";
});

const RING_RADIUS = 5;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

const ringDashOffset = computed(() => {
  const p = percent.value ?? 0;
  return RING_CIRCUMFERENCE * (1 - p / 100);
});

const breakdownSegments = computed(() => {
  const items = usage.value?.breakdown;
  if (!items || items.length === 0) return [];
  const totalEstimated = items.reduce((sum, item) => sum + item.tokens, 0);
  if (totalEstimated <= 0) return [];
  const filledPercent = percent.value ?? 100;
  return items.map((item, idx) => {
    const share = item.tokens / totalEstimated;
    return {
      key: `${item.label}:${idx}`,
      label: item.label,
      color: PALETTE[idx % PALETTE.length]!,
      tokens: item.tokens,
      shareText: formatPercent(share * 100),
      barWidthPercent: filledPercent * share,
    };
  });
});

function formatTokens(n: number): string {
  if (n >= 1_000_000) {
    const val = n / 1_000_000;
    return `${val >= 10 ? val.toFixed(1) : val.toFixed(2).replace(/\.?0+$/, "")}M`;
  }
  if (n >= 1_000) {
    const val = n / 1_000;
    return `${val >= 100 ? Math.round(val) : val.toFixed(1).replace(/\.0$/, "")}K`;
  }
  return `${Math.round(n)}`;
}

const triggerLabel = computed(() => {
  const u = usage.value;
  if (!u) return "";
  if (percent.value !== null) return displayPercent.value;
  return formatTokens(u.total);
});

const summaryText = computed(() => {
  const u = usage.value;
  if (!u) return "";
  if (contextWindow.value > 0) {
    return `${formatTokens(u.total)} / ${formatTokens(contextWindow.value)}`;
  }
  return `${formatTokens(u.total)} tokens`;
});

const triggerTooltip = computed(() => {
  const u = usage.value;
  if (!u) return "";
  if (percent.value !== null) {
    return `Context: ${summaryText.value} (${displayPercent.value})`;
  }
  return `Context: ${summaryText.value}`;
});

const open = ref(false);
</script>

<template>
  <PopoverRoot v-if="visible" v-model:open="open" :modal="false">
    <PopoverTrigger as-child>
      <button
        type="button"
        class="context-usage-trigger"
        :class="[`severity-${severity}`, { open }]"
        :title="triggerTooltip"
        :aria-label="triggerTooltip"
      >
        <svg
          v-if="hasWindow"
          class="context-ring"
          viewBox="0 0 13 13"
          width="13"
          height="13"
          aria-hidden="true"
        >
          <circle
            class="ring-track"
            cx="6.5"
            cy="6.5"
            :r="RING_RADIUS"
            fill="none"
            stroke-width="1.5"
          />
          <circle
            class="ring-fill"
            cx="6.5"
            cy="6.5"
            :r="RING_RADIUS"
            fill="none"
            stroke-width="1.5"
            stroke-linecap="round"
            :stroke-dasharray="RING_CIRCUMFERENCE"
            :stroke-dashoffset="ringDashOffset"
            transform="rotate(-90 6.5 6.5)"
          />
        </svg>
        <span v-if="!hasWindow" class="context-trigger-label">{{ triggerLabel }}</span>
      </button>
    </PopoverTrigger>

    <PopoverPortal>
      <PopoverContent
        v-if="usage"
        class="popup-menu context-usage-popover"
        side="top"
        align="end"
        :side-offset="8"
        :collision-padding="8"
        aria-label="Context usage"
      >
        <div class="popover-top">
          <div class="popover-header">
            <span class="popover-title">Context</span>
            <span class="popover-summary">
              <span class="popover-ratio">{{ summaryText }}</span>
              <span v-if="percent !== null" class="popover-pct" :class="`severity-${severity}`">
                {{ displayPercent }}
              </span>
            </span>
          </div>

          <div class="popover-bar-track" aria-hidden="true">
            <template v-if="breakdownSegments.length > 0">
              <div
                v-for="seg in breakdownSegments"
                :key="seg.key"
                class="popover-bar-segment"
                :style="{ width: `${seg.barWidthPercent}%`, background: seg.color }"
              />
            </template>
            <div
              v-else-if="percent !== null"
              class="popover-bar-segment"
              :class="`severity-${severity}`"
              :style="{ width: `${percent}%` }"
            />
          </div>
        </div>

        <dl v-if="breakdownSegments.length > 0" class="popover-breakdown">
          <div v-for="seg in breakdownSegments" :key="seg.key" class="breakdown-row">
            <dt class="breakdown-label">
              <span class="breakdown-dot" :style="{ background: seg.color }" />
              <span class="breakdown-name">{{ seg.label }}</span>
            </dt>
            <dd class="breakdown-value">
              <span class="breakdown-tokens">~{{ formatTokens(seg.tokens) }}</span>
              <span class="breakdown-share">{{ seg.shareText }}</span>
            </dd>
          </div>
        </dl>
      </PopoverContent>
    </PopoverPortal>
  </PopoverRoot>
  <slot />
</template>

<style scoped>
.context-usage-trigger {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 5px;
  border-radius: 3px;
  color: var(--muted);
  font-size: 11px;
  line-height: 1;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  user-select: none;
  cursor: pointer;
}

.context-usage-trigger:hover,
.context-usage-trigger.open {
  background: var(--hover);
  color: var(--strong);
}

.context-ring {
  flex-shrink: 0;
}

.ring-track {
  stroke: color-mix(in srgb, var(--fg) 18%, transparent);
}

.ring-fill {
  stroke: var(--accent);
  transition: stroke-dashoffset 0.2s ease;
}

.context-usage-trigger.severity-warning {
  color: var(--warning-fg);
}

.severity-warning .ring-fill {
  stroke: var(--warning-fg);
}

.context-usage-trigger.severity-error {
  color: var(--red);
}

.severity-error .ring-fill {
  stroke: var(--red);
}

:global(.popup-menu.context-usage-popover) {
  width: 248px;
  min-width: 0;
  max-width: calc(100vw - 16px);
  padding: 0;
  font-size: 11.5px;
  line-height: 1.4;
  overflow: hidden;
}

.popover-top {
  padding: 8px 10px 9px;
}

.popover-header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 7px;
}

.popover-title {
  font-size: 11px;
  font-weight: 600;
  color: var(--strong);
  letter-spacing: 0.01em;
}

.popover-summary {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  font-variant-numeric: tabular-nums;
  font-size: 11px;
}

.popover-ratio {
  color: var(--muted);
}

.popover-pct {
  font-weight: 600;
  color: var(--strong);
}

.popover-pct.severity-warning {
  color: var(--warning-fg);
}

.popover-pct.severity-error {
  color: var(--red);
}

.popover-bar-track {
  display: flex;
  gap: 1px;
  height: 4px;
  border-radius: 2px;
  background: color-mix(in srgb, var(--fg) 10%, transparent);
  overflow: hidden;
}

.popover-bar-segment {
  height: 100%;
  min-width: 2px;
  background: var(--accent);
}

.popover-bar-segment.severity-warning {
  background: var(--warning-fg);
}

.popover-bar-segment.severity-error {
  background: var(--red);
}

.popover-breakdown {
  margin: 0;
  padding: 4px 0;
  border-top: 1px solid var(--border);
  display: flex;
  flex-direction: column;
}

.breakdown-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 3px 10px;
}

.breakdown-label {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}

.breakdown-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;
}

.breakdown-name {
  color: var(--fg);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.breakdown-value {
  margin: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  font-variant-numeric: tabular-nums;
  flex-shrink: 0;
}

.breakdown-tokens {
  color: var(--muted);
  font-size: 11px;
}

.breakdown-share {
  color: var(--fg);
  font-size: 11px;
  min-width: 28px;
  text-align: right;
}
</style>
