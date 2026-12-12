<script setup lang="ts">
import { computed } from "vue";
import { useService } from "@harness/ui-di";
import { UiTerminalService } from "./index.ts";

const props = defineProps<{ viewId: string }>();
const terminalService = useService(UiTerminalService);

const active = computed(() =>
  props.viewId === "terminal" && terminalService.narrowTabs.value
    ? terminalService.terminals.find((item) => item.id === terminalService.activeId.value)
    : undefined,
);
</script>

<template>
  <span
    v-if="active"
    class="ml-auto mr-1 flex min-w-0 items-center gap-1.5 text-[11px] font-normal text-[var(--muted)]"
    :title="active.title"
  >
    <span class="i-codicon-terminal h-3.5 w-3.5 shrink-0 opacity-80" aria-hidden="true" />
    <span class="truncate">{{ active.title }}</span>
  </span>
  <slot />
</template>
