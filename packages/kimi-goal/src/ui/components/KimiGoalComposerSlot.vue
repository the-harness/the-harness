<script setup lang="ts">
import { useOptionalService } from "@harness/ui-di";
import { computed } from "vue";
import { UiKimiGoalService } from "../service.ts";

const props = defineProps<{
  sessionId?: string;
}>();

const uiGoal = useOptionalService(UiKimiGoalService);
const session = computed(() =>
  props.sessionId ? uiGoal?.forSession(props.sessionId) : uiGoal?.currentSession.value,
);

const currentGoal = computed(() => session.value?.goal.value ?? null);
const goalVisible = computed(
  () =>
    currentGoal.value !== null &&
    (currentGoal.value.status === "active" ||
      currentGoal.value.status === "paused" ||
      currentGoal.value.status === "blocked"),
);

function toggleGoalPauseOrCancel() {
  const g = currentGoal.value;
  if (!g) return;
  if (g.status === "active") {
    void session.value?.pauseGoal("Paused by user");
  } else {
    void session.value?.cancelGoal("Cancelled by user");
  }
}
</script>

<template>
  <span v-if="goalVisible && currentGoal" class="kimi-goal-badge-wrap">
    <button
      type="button"
      class="kgb-pill"
      :title="`Goal (${currentGoal.status}): ${currentGoal.objective} — click to ${currentGoal.status === 'active' ? 'pause' : 'cancel'}`"
      @click="toggleGoalPauseOrCancel"
    >
      <span class="i-codicon-target" />
      <span>goal{{ currentGoal.status === "active" ? "" : ` (${currentGoal.status})` }} · {{ currentGoal.turnsUsed }}t</span>
      <span class="i-codicon-close kgb-x" />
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

.kgb-x {
  opacity: 0.7;
  font-size: 10px;
}

.kgb-pill:hover .kgb-x {
  opacity: 1;
}
</style>
