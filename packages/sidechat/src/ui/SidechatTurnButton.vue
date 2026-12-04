<script setup lang="ts">
import type { AssistantMessage } from "@harness/llm";
import { IconButton } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { UiSidechatService } from "./index.ts";

defineProps<{
  message: AssistantMessage;
  sessionId?: string;
}>();

const sidechat = useService(UiSidechatService);
</script>

<template>
  <slot />
  <IconButton
    v-if="sessionId"
    icon="i-codicon-comment-discussion"
    label="Start Side Chat After This Turn"
    @click="sidechat.create(sessionId, { afterMessageId: message.id })"
  />
</template>
