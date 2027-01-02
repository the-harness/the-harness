<script setup lang="ts">
import type { CredentialSummary } from "../contract.ts";

defineProps<{
  readonly credentials: readonly CredentialSummary[];
  readonly loading?: boolean;
}>();

const emit = defineEmits<{
  (e: "fill", credentialId: string): void;
  (e: "dismiss"): void;
}>();
</script>

<template>
  <div
    v-if="credentials.length > 0"
    class="harness-autofill-bar"
    role="region"
    aria-label="Virtual Autofill"
  >
    <span class="harness-autofill-label">Autofill login:</span>
    <div class="harness-autofill-actions">
      <button
        v-for="cred in credentials"
        :key="cred.id"
        type="button"
        class="harness-autofill-btn"
        :disabled="loading"
        @click="emit('fill', cred.id)"
      >
        <span class="i-codicon-key" aria-hidden="true" />
        <span>Fill {{ cred.username }} for {{ cred.hostname }}</span>
      </button>
    </div>
    <button
      type="button"
      class="harness-autofill-dismiss"
      aria-label="Dismiss autofill bar"
      @click="emit('dismiss')"
    >
      <span class="i-codicon-close" aria-hidden="true" />
    </button>
  </div>
</template>

<style scoped>
.harness-autofill-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  background: color-mix(in srgb, var(--h-accent) 10%, var(--h-surface));
  border-bottom: 1px solid var(--h-border);
  color: var(--h-fg);
  font-size: 12px;
  flex-wrap: wrap;
}

.harness-autofill-label {
  color: var(--h-muted);
  white-space: nowrap;
}

.harness-autofill-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1;
  flex-wrap: wrap;
}

.harness-autofill-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border-radius: 4px;
  border: 1px solid transparent;
  background: var(--h-button);
  color: #ffffff;
  font-size: 12px;
  cursor: pointer;
}

.harness-autofill-btn:hover:not(:disabled) {
  background: var(--h-button-hover);
}

.harness-autofill-btn:disabled {
  opacity: 0.6;
  cursor: default;
}

.harness-autofill-dismiss {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border: none;
  border-radius: 3px;
  background: transparent;
  color: var(--h-muted);
  font-size: 14px;
  cursor: pointer;
  padding: 0;
}

.harness-autofill-dismiss:hover {
  background: var(--h-hover);
  color: var(--h-strong);
}
</style>
