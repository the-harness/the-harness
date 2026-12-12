<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: IconButton, ActionBar. Adaptation: session fork action with pending feedback. -->
<script setup lang="ts">
import type { AssistantMessage } from "@harness/llm";
import type { SessionId } from "@harness/session-manager/types";
import { IconButton } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { UiSessionForkService } from "./index.ts";
import { ref } from "vue";

const props = defineProps<{
  message: AssistantMessage;
  sessionId?: SessionId;
}>();

const sessionFork = useService(UiSessionForkService);
const forking = ref(false);

async function fork() {
  if (forking.value || !props.sessionId) return;
  forking.value = true;
  try {
    await sessionFork.fork(props.sessionId, { afterMessageId: props.message.id });
  } finally {
    forking.value = false;
  }
}
</script>

<template>
  <slot />
  <IconButton
    v-if="sessionId"
    :icon="forking ? 'i-codicon-loading animate-spin motion-reduce:animate-none' : 'i-codicon-worktree'"
    :label="forking ? 'Forking session…' : 'Fork Session After This Turn'"
    :disabled="forking"
    :aria-busy="forking || undefined"
    @click="fork"
  />
</template>
