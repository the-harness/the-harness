<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: IconButton, ActionBar. Adaptation: fill action feedback and duplicate activation guard. -->
<script setup lang="ts">
import type { AssistantMessage } from "@harness/llm";
import type { SessionId } from "@harness/session-manager/types";
import { ChatTabDescriptor } from "@harness/ui-chat-workbench";
import { IconButton } from "@harness/ui-components-base";
import { useOptionalService, useService } from "@harness/ui-di";
import { TabContext } from "@harness/ui-tabs";
import { computed, onScopeDispose, ref } from "vue";
import { UiSidechatFillService } from "./index.ts";

const props = defineProps<{
  message: AssistantMessage;
  sessionId?: SessionId;
}>();

const fill = useService(UiSidechatFillService);
const tab = useOptionalService(TabContext)?.tab;
const effectiveSessionId = computed(() =>
  tab?.descriptor instanceof ChatTabDescriptor ? tab.descriptor.sessionId : props.sessionId,
);
const parentIsSidechat = computed(() => {
  const parentId = effectiveSessionId.value && fill.getParentSessionId(effectiveSessionId.value);
  return Boolean(parentId && fill.getParentSessionId(parentId));
});
const filled = ref(false);
let resetTimer: ReturnType<typeof setTimeout> | undefined;

onScopeDispose(() => {
  clearTimeout(resetTimer);
});

function handleFill() {
  if (filled.value || !effectiveSessionId.value || !fill.fillToParent(effectiveSessionId.value)) return;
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
    :label="parentIsSidechat
      ? (filled ? 'Filled into parent side chat' : 'Fill into parent side chat')
      : (filled ? 'Filled into main chat' : 'Fill into main chat')"
    :disabled="filled"
    @pointerdown.stop.prevent
    @click="handleFill"
  />
</template>
