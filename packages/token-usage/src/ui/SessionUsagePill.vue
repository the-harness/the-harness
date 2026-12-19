<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: Toolbar, Button, Hover. Adaptation: Ultra-quiet 20px flat composer toolbar pill displaying compact session token usage with Reka UI popover. -->
<script setup lang="ts">
import type { SessionId } from "@harness/session-manager/types";
import { UiSessionTitleService } from "@harness/session-title/ui";
import { useOptionalService } from "@harness/ui-di";
import { PopoverContent, PopoverPortal, PopoverRoot, PopoverTrigger } from "reka-ui";
import { computed, ref } from "vue";
import {
  formatCompactTokens,
  formatCostSummary,
  formatCostText,
  isLowCacheHit,
} from "./format.ts";
import { UiTokenUsageService } from "./service.ts";
import SessionUsagePopover from "./SessionUsagePopover.vue";

const props = defineProps<{
  readonly sessionId?: SessionId;
}>();

const tokenUsage = useOptionalService(UiTokenUsageService);
const sessionTitles = useOptionalService(UiSessionTitleService);

const open = ref(false);

const sessionView = computed(() =>
  props.sessionId && tokenUsage ? tokenUsage.forSession(props.sessionId) : undefined,
);

const own = computed(() => sessionView.value?.own.value);
const family = computed(() => sessionView.value?.family.value);
const cacheBusts = computed(() => sessionView.value?.cacheBusts.value ?? []);

const displayTotals = computed(() => {
  if (own.value && own.value.totals.calls > 0) return own.value.totals;
  if (family.value && family.value.totals.calls > 0) return family.value.totals;
  return undefined;
});

const visible = computed(() => displayTotals.value !== undefined);

const pillLabel = computed(() => {
  const t = displayTotals.value;
  if (!t) return "";
  const tokens = formatCompactTokens(t.processedTokens);
  const summary = formatCostSummary(t.costByCurrency, t.unpricedCalls);
  if (!summary.unpricedOnly && summary.text !== "—") {
    return `${formatCostText(t.costByCurrency, t.unpricedCalls)} · ${tokens}`;
  }
  return tokens;
});

const hasAlert = computed(() => {
  if (cacheBusts.value.length > 0) return true;
  return displayTotals.value ? isLowCacheHit(displayTotals.value) : false;
});

const triggerTooltip = computed(() => {
  const t = displayTotals.value;
  if (!t) return "Session token usage";
  const parts = [`Session usage: ${pillLabel.value}`];
  if (cacheBusts.value.length > 0) {
    parts.push(
      cacheBusts.value.length === 1
        ? "1 cache bust detected"
        : `${cacheBusts.value.length} cache busts detected`,
    );
  } else if (isLowCacheHit(t)) {
    parts.push("Low cache hit rate");
  }
  return parts.join(" · ");
});

const sessionTitle = computed(() => {
  if (!props.sessionId || !sessionTitles) return undefined;
  return sessionTitles.title(props.sessionId).trim() || undefined;
});

function handleOpenAnalytics(): void {
  open.value = false;
  tokenUsage?.openAnalytics(
    props.sessionId
      ? {
          sessionId: props.sessionId,
          sessionTitle: sessionTitle.value,
        }
      : undefined,
  );
}
</script>

<template>
  <PopoverRoot v-if="visible" v-model:open="open" :modal="false">
    <PopoverTrigger as-child>
      <button
        type="button"
        class="session-usage-pill"
        :class="{ open, alert: hasAlert }"
        :title="triggerTooltip"
        :aria-label="triggerTooltip"
      >
        <span v-if="hasAlert" class="alert-dot" aria-hidden="true" />
        <span class="pill-text">{{ pillLabel }}</span>
      </button>
    </PopoverTrigger>
    <PopoverPortal>
      <PopoverContent
        class="popup-menu session-usage-popover"
        side="top"
        align="end"
        :side-offset="8"
        :collision-padding="8"
      >
        <SessionUsagePopover
          :own="own"
          :family="family"
          :cache-busts="cacheBusts"
          @open-analytics="handleOpenAnalytics"
        />
      </PopoverContent>
    </PopoverPortal>
  </PopoverRoot>
  <slot />
</template>

<style scoped>
.session-usage-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 20px;
  padding: 0 5px;
  border: 0;
  border-radius: 3px;
  background: transparent;
  color: var(--muted);
  font-size: 11px;
  line-height: 1;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  user-select: none;
  cursor: pointer;
}

.session-usage-pill:hover,
.session-usage-pill.open {
  background: var(--hover);
  color: var(--strong);
}

.alert-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--warning-fg);
  flex-shrink: 0;
}

.pill-text {
  line-height: 1;
}

:global(.popup-menu.session-usage-popover) {
  padding: 0;
  min-width: 0;
  overflow: hidden;
}
</style>
