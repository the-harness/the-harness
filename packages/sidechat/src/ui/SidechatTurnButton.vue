<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: IconButton, ActionBar. Adaptation: side chat creation action with pending feedback. -->
<script setup lang="ts">
import type { AssistantMessage } from "@harness/llm";
import type { SessionId } from "@harness/session-manager/types";
import { IconButton } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { UiSidechatService } from "./index.ts";
import { ref } from "vue";

const props = defineProps<{
  message: AssistantMessage;
  sessionId?: SessionId;
}>();

const sidechat = useService(UiSidechatService);
const creating = ref(false);

async function create() {
  if (creating.value || !props.sessionId) return;
  creating.value = true;
  try {
    await sidechat.create(props.sessionId, { afterMessageId: props.message.id });
  } finally {
    creating.value = false;
  }
}
</script>

<template>
  <slot />
  <IconButton
    v-if="sessionId"
    :icon="creating ? 'i-codicon-loading animate-spin motion-reduce:animate-none' : 'i-codicon-comment-discussion'"
    :label="creating ? 'Starting side chat…' : 'Start Side Chat After This Turn'"
    :disabled="creating"
    :aria-busy="creating || undefined"
    @click="create"
  />
</template>
