<script setup lang="ts">
import { useOptionalService } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { computed, ref } from "vue";
import { UiKimiGoalService } from "../service.ts";

const uiGoal = useOptionalService(UiKimiGoalService);
const notifications = useOptionalService(UiNotificationService);
const pending = ref(false);

const currentGoal = computed(() => uiGoal?.goal.value ?? null);
const goalVisible = computed(
  () =>
    currentGoal.value !== null &&
    (currentGoal.value.status === "active" ||
      currentGoal.value.status === "paused" ||
      currentGoal.value.status === "blocked"),
);

const action = computed(() => currentGoal.value?.status === "active" ? "Pause" : "Cancel");

async function toggleGoalPauseOrCancel() {
  if (!uiGoal || !goalVisible.value || pending.value) return;
  const pause = action.value === "Pause";
  pending.value = true;
  try {
    if (pause) await uiGoal.pauseGoal("Paused by user");
    else await uiGoal.cancelGoal("Cancelled by user");
  } catch {
    notifications?.error(`Couldn’t ${pause ? "pause" : "cancel"} the goal. Try again.`);
  } finally {
    pending.value = false;
  }
}
</script>

<template>
  <span v-if="goalVisible && currentGoal" class="kimi-goal-badge-wrap">
    <button
      type="button"
      class="kgb-pill"
      :aria-label="`${action} goal`"
      :aria-busy="pending"
      :aria-disabled="pending"
      :title="`${action} goal (${currentGoal.status}): ${currentGoal.objective}`"
      @click="toggleGoalPauseOrCancel"
    >
      <span class="i-codicon-target" aria-hidden="true" />
      <span>goal{{ currentGoal.status === "active" ? "" : ` (${currentGoal.status})` }} · {{ currentGoal.turnsUsed }}t</span>
      <span v-if="pending" class="i-codicon-loading kgb-action kgb-pending" aria-hidden="true" />
      <span v-else :class="[action === 'Pause' ? 'i-codicon-debug-pause' : 'i-codicon-close', 'kgb-action']" aria-hidden="true" />
    </button>
  </span>
  <slot />
</template>

<style scoped>
.kimi-goal-badge-wrap {
  display: inline-flex;
  align-items: center;
}

.kgb-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 20px;
  padding: 0 6px;
  border-radius: 2px;
  border: 1px solid color-mix(in srgb, var(--accent) 45%, transparent);
  background: var(--menu-selection);
  color: var(--accent);
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}

.kgb-pill:hover {
  border-color: var(--accent);
}

.kgb-pill[aria-disabled="true"] {
  cursor: wait;
}

.kgb-action {
  opacity: 0.7;
  font-size: 10px;
}

.kgb-pill:hover .kgb-action {
  opacity: 1;
}

.kgb-pending {
  animation: kgb-spin 1s linear infinite;
}

@keyframes kgb-spin {
  to { transform: rotate(360deg); }
}
</style>
