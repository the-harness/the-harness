<script setup lang="ts">
import { useOptionalService } from "@harness/ui-di";
import { computed } from "vue";
import { UiKimiSwarmService } from "../service.ts";

const props = defineProps<{
  sessionId?: string;
}>();

const uiSwarm = useOptionalService(UiKimiSwarmService);
const session = computed(() =>
  props.sessionId ? uiSwarm?.forSession(props.sessionId) : uiSwarm?.currentSession.value,
);

const swarmActive = computed(() => session.value?.swarmMode.value.active ?? false);
const hasForegroundAgent = computed(() =>
  Object.values(session.value?.agents.value ?? {}).some(
    (a) => !a.detached && (a.phase === "running" || a.phase === "spawning" || a.phase === "queued"),
  ),
);

function exitSwarm() {
  void session.value?.setSwarmMode(false);
}


function detachAll() {
  void session.value?.detachForeground();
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
