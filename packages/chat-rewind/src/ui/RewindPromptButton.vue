<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: IconButton, ActionBar. Adaptation: rewind-and-edit action on user prompt with pending feedback. -->
<script setup lang="ts">
import type { UserMessage } from "@harness/llm";
import type { SessionId } from "@harness/session-manager/types";
import { IconButton } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { ref } from "vue";
import { UiChatRewindService } from "./index.ts";

const props = defineProps<{
  message: UserMessage;
  sessionId?: SessionId;
}>();

const chatRewind = useService(UiChatRewindService);
const rewinding = ref(false);

async function rewind() {
  if (rewinding.value || !props.sessionId) return;
  rewinding.value = true;
  try {
    await chatRewind.rewind(props.sessionId, { messageId: props.message.id });
  } finally {
    rewinding.value = false;
  }
}
</script>

<template>
  <slot />
  <IconButton
    v-if="sessionId && chatRewind.isEnabled(sessionId)"
    :icon="rewinding ? 'i-codicon-loading animate-spin motion-reduce:animate-none' : 'i-codicon-edit'"
    :label="rewinding ? 'Rewinding…' : 'Edit & rewind'"
    :disabled="rewinding"
    :aria-busy="rewinding || undefined"
    @click="rewind"
  />
</template>
