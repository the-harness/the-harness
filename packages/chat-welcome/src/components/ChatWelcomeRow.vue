<script setup lang="ts">
defineProps<{
  readonly icon?: string;
  readonly label: string;
  readonly value: string;
  readonly title?: string;
}>();
</script>

<template>
  <div class="chat-welcome-row" :title="title">
    <span class="chat-welcome-row-label">
      <slot name="icon">
        <span v-if="icon" :class="icon" class="chat-welcome-row-icon" aria-hidden="true" />
      </slot>
      <span>{{ label }}</span>
    </span>
    <span class="chat-welcome-row-value">{{ value }}</span>
  </div>
</template>

<style scoped>
.chat-welcome-row {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 12px;
  line-height: 20px;
  text-align: left;
}

.chat-welcome-row-label {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: none;
  color: var(--subtle);
  white-space: nowrap;
}

.chat-welcome-row-icon {
  flex: none;
  font-size: 13px;
  color: var(--subtle);
}

.chat-welcome-row-value {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--muted);
}
</style>
