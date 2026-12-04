<script setup lang="ts">
import type { AssistantMessage } from "@harness/llm";
import { ChatTabDescriptor } from "@harness/ui-chat-workbench";
import { IconButton } from "@harness/ui-components-base";
import { useOptionalService, useService } from "@harness/ui-di";
import { TabContext } from "@harness/ui-tabs";
import { computed, onScopeDispose, ref } from "vue";
import { UiSidechatFillService } from "./index.ts";

const props = defineProps<{
  message: AssistantMessage;
  sessionId?: string;
}>();

const fill = useService(UiSidechatFillService);
const tab = useOptionalService(TabContext)?.tab;
const effectiveSessionId = computed(() =>
  tab?.descriptor instanceof ChatTabDescriptor ? tab.descriptor.sessionId : props.sessionId,
);
const filled = ref(false);
let resetTimer: ReturnType<typeof setTimeout> | undefined;

onScopeDispose(() => {
  clearTimeout(resetTimer);
});

function handleFill() {
  if (!effectiveSessionId.value || !fill.fillToParent(effectiveSessionId.value)) return;
  filled.value = true;
  clearTimeout(resetTimer);
  resetTimer = setTimeout(() => {
    filled.value = false;
  }, 1500);
}
</script>

<template>
  <slot />
  <IconButton
    v-if="effectiveSessionId && fill.canFill(effectiveSessionId, message)"
    :icon="filled ? 'i-codicon-check' : 'i-codicon-reply'"
    :label="filled ? 'Filled into main chat' : 'Fill into main chat'"
    @click="handleFill"
  />
</template>
