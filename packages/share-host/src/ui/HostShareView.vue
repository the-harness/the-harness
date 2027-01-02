<script setup lang="ts">
import type { ShareRecord } from "@harness/share";
import { StateSyncClientService } from "@harness/state-sync";
import { Button, useCopyAction } from "@harness/ui-components-base";
import { useOptionalService } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import { computed } from "vue";
import { ShareHostStateSyncContract } from "../contract.ts";

const props = defineProps<{
  readonly share: ShareRecord;
  readonly secret: string;
}>();

const notifications = useOptionalService(UiNotificationService);
const stateSync = useOptionalService(StateSyncClientService)?.use(ShareHostStateSyncContract);

const isLoopback = computed(() => {
  const host = window.location.hostname;
  return host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
});

const baseOrigin = computed(() =>
  isLoopback.value ? (stateSync?.lanOrigin.value ?? window.location.origin) : window.location.origin,
);

const shareUrl = computed(() => `${baseOrigin.value}/s/${props.share.id}#${props.secret}`);

const hint = computed(() => {
  if (stateSync?.lanOrigin.value || !isLoopback.value) {
    return "LAN link — accessible to devices on the same network.";
  }
  return "Local only — start the server with --host 0.0.0.0 to share on the same network.";
});

const { copied, copyText } = useCopyAction({
  key: () => shareUrl.value,
  onError: () => notifications?.error("Could not copy link automatically."),
});

function copyUrl(): void {
  void copyText(shareUrl.value);
}
</script>

<template>
  <div class="host-share">
    <div class="host-share-row">
      <div class="host-share-input-wrap">
        <span class="i-codicon-link host-share-icon" aria-hidden="true" />
        <input
          :value="shareUrl"
          readonly
          aria-label="Share link"
          class="host-share-input"
          @focus="($event.target as HTMLInputElement).select()"
        />
      </div>
      <Button variant="primary" class="host-share-copy" @click="copyUrl">
        <span :class="copied ? 'i-codicon-check' : 'i-codicon-copy'" aria-hidden="true" />
        <span>{{ copied ? "Copied" : "Copy" }}</span>
      </Button>
    </div>
    <p class="host-share-hint">
      <span class="i-codicon-info host-share-hint-icon" aria-hidden="true" />
      <span>{{ hint }}</span>
    </p>
  </div>
</template>

<style scoped>
.host-share {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.host-share-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.host-share-input-wrap {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1 1 auto;
  min-width: 0;
  height: 26px;
  box-sizing: border-box;
  padding: 0 8px;
  border: 1px solid var(--dropdown-border, var(--control-border, var(--border)));
  border-radius: 3px;
  background: var(--settings-input-surface, var(--input));
  transition: border-color 0.12s ease;
}

.host-share-input-wrap:focus-within {
  border-color: var(--vscode-focusBorder, var(--selection-border));
}

.host-share-icon {
  flex: 0 0 auto;
  font-size: 12px;
  color: var(--muted);
}

.host-share-input {
  flex: 1 1 auto;
  min-width: 0;
  border: 0;
  padding: 0;
  background: transparent;
  color: var(--strong);
  font-family: var(--font-mono, monospace);
  font-size: 11px;
  outline: none;
}

.host-share-copy {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  flex: 0 0 auto;
  min-width: 78px;
  height: 26px;
  box-sizing: border-box;
}

.host-share-hint {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin: 0;
  color: var(--muted);
  font-size: 11.5px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.host-share-hint-icon {
  flex: 0 0 auto;
  margin-top: 2px;
  font-size: 12px;
  opacity: 0.8;
}
</style>
