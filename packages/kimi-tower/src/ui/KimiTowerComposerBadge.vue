<script setup lang="ts">
import { useOptionalService } from "@harness/ui-di";
import { computed } from "vue";
import { UiKimiTowerService } from "./service.ts";

const props = defineProps<{
  sessionId?: string;
}>();

const uiTower = useOptionalService(UiKimiTowerService);
const session = computed(() =>
  props.sessionId ? uiTower?.forSession(props.sessionId) : uiTower?.currentSession.value,
);
const towerActive = computed(() => session.value?.towerMode.value.active ?? false);

function exitTower() {
  void session.value?.setTowerMode(false);
}
</script>

<template>
  <button
    v-if="towerActive"
    type="button"
    class="kcb-pill mode"
    title="Tower mode active — click to exit (/tower off)"
    @click="exitTower"
  >
    <span class="i-codicon-layers" />
    <span>tower</span>
    <span class="i-codicon-close kcb-x" />
  </button>
</template>

<style scoped>
.kcb-pill {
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

.kcb-pill:hover {
  background: var(--hover);
  color: var(--fg);
}

.kcb-x {
  font-size: 10px;
  opacity: 0.75;
}
</style>
