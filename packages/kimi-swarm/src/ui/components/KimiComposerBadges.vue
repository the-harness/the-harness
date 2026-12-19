<script setup lang="ts">
import type { SessionId } from "@harness/session-manager/types";
import { useOptionalService } from "@harness/ui-di";
import { computed } from "vue";
import { UiNotificationService } from "@harness/ui-notifications";
import { UiKimiSwarmService } from "../service.ts";

const props = defineProps<{
  sessionId?: SessionId;
}>();

const uiSwarm = useOptionalService(UiKimiSwarmService);
const notifications = useOptionalService(UiNotificationService);
const session = computed(() =>
  props.sessionId ? uiSwarm?.forSession(props.sessionId) : uiSwarm?.currentSession.value,
);

const swarmActive = computed(() => session.value?.swarmMode.value.active ?? false);
const hasForegroundAgent = computed(() =>
  Object.values(session.value?.agents.value ?? {}).some(
    (a) => !a.detached && (a.phase === "running" || a.phase === "spawning" || a.phase === "queued"),
  ),
);

async function exitSwarm() {
  try {
    await session.value?.setSwarmMode(false);
  } catch (error) {
    notifications?.notify(error instanceof Error ? error.message : "Failed to exit swarm mode");
  }
}


async function detachAll() {
  try {
    if (!await session.value?.detachForeground()) throw new Error("Failed to move subagents to background");
  } catch (error) {
    notifications?.notify(error instanceof Error ? error.message : "Failed to move subagents to background");
  }
}
</script>

<template>
  <span v-if="swarmActive || hasForegroundAgent" class="kimi-composer-badges">
    <button
      v-if="swarmActive"
      type="button"
      class="kcb-pill mode"
      title="Swarm mode active — click to exit (/swarm off)"
      @click="exitSwarm"
    >
      <span class="i-codicon-hubot" />
      <span>swarm</span>
      <span class="i-codicon-close kcb-x" />
    </button>
    <button
      v-if="hasForegroundAgent"
      type="button"
      class="kcb-pill hint"
      title="Move running foreground subagents to background (Ctrl+B)"
      @click="detachAll"
    >
      <span>Ctrl+B background</span>
    </button>
  </span>
</template>

<style scoped>
.kimi-composer-badges {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.kcb-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 20px;
  padding: 0 6px;
  border-radius: 2px;
  border: 1px solid var(--control-border);
  background: var(--surface);
  color: var(--muted);
  font-size: 11px;
  cursor: pointer;
}

.kcb-pill.mode {
  border-color: color-mix(in srgb, var(--accent) 45%, transparent);
  background: var(--menu-selection);
  color: var(--accent);
  font-weight: 600;
}

.kcb-pill:hover {
  background: var(--hover);
  color: var(--fg);
}

.kcb-x {
  font-size: 10px;
  opacity: 0.75;
}
</style>
