<script setup lang="ts">
import type { SessionId } from "@harness/session-manager/types";
import { useOptionalService } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { computed, reactive } from "vue";
import { UiKimiGoalService } from "../service.ts";

const props = defineProps<{
  sessionId?: SessionId;
}>();

const uiGoal = useOptionalService(UiKimiGoalService);
const notifications = useOptionalService(UiNotificationService);
const pendingSessions = reactive(new Set<string>());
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

const action = computed(() => currentGoal.value?.status === "active" ? "Pause" : "Cancel");
const pending = computed(() => pendingSessions.has(session.value?.sessionId ?? ""));

async function toggleGoalPauseOrCancel() {
  const owner = session.value;
  if (!owner || !goalVisible.value || pending.value) return;
  const pause = action.value === "Pause";
  pendingSessions.add(owner.sessionId);
  try {
    if (pause) await owner.pauseGoal("Paused by user");
    else await owner.cancelGoal("Cancelled by user");
  } catch {
    notifications?.error(`Couldn’t ${pause ? "pause" : "cancel"} the goal. Try again.`);
  } finally {
    pendingSessions.delete(owner.sessionId);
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
