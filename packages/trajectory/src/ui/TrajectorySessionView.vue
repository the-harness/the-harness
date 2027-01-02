<script setup lang="ts">
import { computed, inject, onScopeDispose, watch } from "vue";
import type { SessionId } from "@harness/session-manager/types";
import { UiChatManagerService } from "@harness/ui-chat-manager";
import { ViewVisibility } from "@harness/ui-components-view";
import { useService } from "@harness/ui-di";
import TrajectoryView from "./components/TrajectoryView.vue";
import { UiTrajectoryService } from "../ui.ts";
import "./style.css";

const props = defineProps<{
  sessionId: SessionId;
}>();

const sessionScope = useService(UiChatManagerService).scope(props.sessionId);
const trajectory = sessionScope.getOptional(UiTrajectoryService);
const panelVisible = inject(
  ViewVisibility,
  computed(() => true),
);

let stopSubscription: (() => void) | undefined;

watch(
  () => panelVisible.value,
  (visible) => {
    if (!trajectory) return;
    if (visible) {
      if (!stopSubscription) stopSubscription = trajectory.start();
    } else {
      stopSubscription?.();
      stopSubscription = undefined;
    }
  },
  { immediate: true },
);

onScopeDispose(() => {
  stopSubscription?.();
  stopSubscription = undefined;
});
</script>

<template>
  <div v-if="trajectory" class="trajectory-session-view">
    <TrajectoryView
      :records="trajectory.records.value"
      :requests="trajectory.requests.value"
      :loading="trajectory.loading.value"
      theme="host"
    />
  </div>
  <section v-else class="trajectory-session-empty" aria-label="Trajectory">
    <p class="trajectory-empty-text">Trajectory is unavailable for this session.</p>
  </section>
</template>

<style scoped>
.trajectory-session-view {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
}

.trajectory-session-empty {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  color: var(--fg);
  font-size: 13px;
}

.trajectory-empty-text {
  padding: 8px 12px 10px 20px;
  color: var(--muted);
  font-size: 13px;
  line-height: 1.4;
}
</style>
