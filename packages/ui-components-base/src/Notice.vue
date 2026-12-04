<script setup lang="ts">
import { useTemplateRef } from "vue";
import IconButton from "./IconButton.vue";
import type { NoticeSeverity } from "./types.ts";

withDefaults(
  defineProps<{
    severity?: NoticeSeverity;
    variant?: "inline" | "banner";
    dismissible?: boolean;
    dismissLabel?: string;
  }>(),
  {
    severity: "info",
    variant: "inline",
    dismissible: false,
    dismissLabel: "Dismiss",
  },
);

const emit = defineEmits<{ dismiss: [] }>();
const root = useTemplateRef("root");

const icons: Record<NoticeSeverity, string> = {
  success: "i-codicon-check",
  info: "i-codicon-info",
  warning: "i-codicon-warning",
  error: "i-codicon-error",
};

defineExpose({
  focus: () => root.value?.focus(),
});
</script>

<template>
  <div
    ref="root"
    class="ui-notice"
    :class="`is-${variant}`"
    :data-severity="severity"
    :role="severity === 'error' ? 'alert' : 'status'"
  >
    <span class="ui-notice-icon" :class="icons[severity]" aria-hidden="true" />
    <div class="ui-notice-body">
      <slot />
    </div>
    <div v-if="$slots.actions" class="ui-notice-actions">
      <slot name="actions" />
    </div>
    <IconButton
      v-if="dismissible"
      class="ui-notice-dismiss"
      icon="i-codicon-close"
      :label="dismissLabel"
      @click="emit('dismiss')"
    />
  </div>
</template>

<style scoped>
.ui-notice {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  font-size: 12px;
  line-height: 1.45;
  color: var(--fg);
}

.ui-notice:focus {
  outline: none;
}

.ui-notice:focus-visible {
  outline: 1px solid var(--selection-border);
  outline-offset: 2px;
}

.ui-notice-icon {
  flex: none;
  margin-top: 2px;
  font-size: 14px;
  color: var(--accent);
}

.ui-notice[data-severity="success"] .ui-notice-icon {
  color: var(--green);
}

.ui-notice[data-severity="warning"] .ui-notice-icon {
  color: var(--warning-fg);
}

.ui-notice[data-severity="error"] .ui-notice-icon {
  color: var(--red);
}

.ui-notice-body {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.ui-notice.is-inline[data-severity="success"] .ui-notice-body {
  color: var(--green);
}

.ui-notice.is-inline[data-severity="warning"] .ui-notice-body {
  color: var(--warning-fg);
}

.ui-notice.is-inline[data-severity="error"] .ui-notice-body {
  color: var(--red);
}

.ui-notice.is-banner {
  align-items: center;
  padding: 6px 10px;
  border: 1px solid var(--control-border);
  border-radius: 4px;
  background: var(--raised);
  gap: 8px;
}

.ui-notice.is-banner .ui-notice-icon {
  margin-top: 0;
}

.ui-notice.is-banner[data-severity="success"] {
  background: color-mix(in srgb, var(--green) 12%, var(--bg));
  border-color: color-mix(in srgb, var(--green) 45%, var(--control-border));
}

.ui-notice.is-banner[data-severity="warning"] {
  background: var(--warning-bg);
  border-color: color-mix(in srgb, var(--warning-fg) 55%, var(--control-border));
}

.ui-notice.is-banner[data-severity="error"] {
  background: var(--error-bg);
  border-color: var(--error-border);
  color: var(--error-fg);
}

.ui-notice-actions {
  display: flex;
  flex: none;
  align-items: center;
  gap: 6px;
}

.ui-notice-dismiss {
  flex: none;
}
</style>
