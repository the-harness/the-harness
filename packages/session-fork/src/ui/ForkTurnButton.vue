<script setup lang="ts">
import type { AssistantMessage } from "@harness/llm";
import { IconButton } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { UiSessionForkService } from "./index.ts";

defineProps<{
  message: AssistantMessage;
  sessionId?: string;
}>();

const sessionFork = useService(UiSessionForkService);
</script>

<template>
  <slot />
  <IconButton
    v-if="sessionId"
    icon="i-codicon-worktree"
    label="Fork Session After This Turn"
    @click="sessionFork.fork(sessionId, { afterMessageId: message.id })"
  />
</template>
