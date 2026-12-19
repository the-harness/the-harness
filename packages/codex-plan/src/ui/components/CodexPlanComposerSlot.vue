<script setup lang="ts">
import type { SessionId } from "@harness/session-manager/types";
import { useOptionalService } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { computed, ref } from "vue";
import { UiCodexPlanService } from "../service.ts";

const props = defineProps<{
  sessionId?: SessionId;
}>();

const uiPlan = useOptionalService(UiCodexPlanService);
const notifications = useOptionalService(UiNotificationService);
const pending = ref(false);

const session = computed(() =>
  props.sessionId ? uiPlan?.forSession(props.sessionId) : uiPlan?.currentSession.value,
);
const mode = computed(() => session.value?.mode.value);
const active = computed(() => mode.value === "plan");

async function togglePlan() {
  const owner = session.value;
  if (!owner || mode.value === undefined || pending.value) return;
  pending.value = true;
  try {
    await owner.setMode(active.value ? "default" : "plan");
  } catch {
    notifications?.error("Couldn't toggle plan mode. Try again.");
  } finally {
    pending.value = false;
  }
}
</script>

<template>
  <button
    v-if="mode !== undefined"
    type="button"
    class="plan-pill"
    :class="{ active }"
    :aria-pressed="active"
    :aria-busy="pending"
    :title="active ? 'Switch to default mode (/plan off)' : 'Switch to plan mode (/plan on)'"
    @click="togglePlan"
  >
    <span class="i-codicon-checklist" aria-hidden="true" />
    <span>plan</span>
  </button>
  <slot />
</template>

<style scoped>
.plan-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 8px;
  border-radius: 999px;
  border: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.25));
  background: transparent;
  color: var(--vscode-descriptionForeground, inherit);
  font-size: 12px;
  cursor: pointer;
}

.plan-pill.active {
  background: var(--vscode-badge-background, rgba(59, 130, 246, 0.16));
  color: var(--vscode-badge-foreground, inherit);
  border-color: var(--vscode-focusBorder, currentColor);
}
</style>
