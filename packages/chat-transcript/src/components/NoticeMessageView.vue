<script setup lang="ts">
import { computed } from "vue";
import type { NoticeMessage } from "../types.ts";

const props = defineProps<{
  readonly message: NoticeMessage;
}>();

const iconClass = computed(() => {
  switch (props.message.severity) {
    case "success":
      return "i-codicon-pass";
    case "warning":
      return "i-codicon-warning";
    case "error":
      return "i-codicon-error";
    default:
      return "i-codicon-info";
  }
});
</script>

<template>
  <div class="chat-notice-row" :class="message.severity ?? 'info'" role="status">
    <span class="chat-notice-icon" :class="iconClass" aria-hidden="true" />
    <span class="chat-notice-text">{{ message.text }}</span>
  </div>
</template>

<style scoped>
.chat-notice-row {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 0;
  font-size: 12px;
  line-height: 1.4;
  color: var(--vscode-descriptionForeground, var(--fg-muted, inherit));
}

.chat-notice-icon {
  flex-shrink: 0;
  font-size: 13px;
}

.chat-notice-row.warning .chat-notice-icon {
  color: var(--vscode-notificationsWarningIcon-foreground, #cca700);
}

.chat-notice-row.error .chat-notice-icon {
  color: var(--vscode-notificationsErrorIcon-foreground, #f14c4c);
}

.chat-notice-row.success .chat-notice-icon {
  color: var(--vscode-testing-iconPassed, #73c991);
}
</style>
