<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: Dialog, IconButton. Adaptation: Centered Settings-style workbench dialog hosting TokenUsageAnalyticsTab, matching WorkbenchShell's Settings/Keybindings dialog chrome. -->
<script setup lang="ts">
import { IconButton } from "@harness/ui-components-base";
import { useOptionalService } from "@harness/ui-di";
import {
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
} from "reka-ui";
import { computed } from "vue";
import { UiTokenUsageService } from "./service.ts";
import TokenUsageAnalyticsTab from "./TokenUsageAnalyticsTab.vue";

const tokenUsage = useOptionalService(UiTokenUsageService);

const open = computed({
  get: () => tokenUsage?.isOpen.value ?? false,
  set: (value: boolean) => {
    if (!tokenUsage) return;
    if (value) tokenUsage.openAnalytics();
    else tokenUsage.closeAnalytics();
  },
});
</script>

<template>
  <DialogRoot v-if="tokenUsage" v-model:open="open">
    <DialogPortal>
      <DialogOverlay class="dialog-overlay token-usage-backdrop" />
      <DialogContent
        class="token-usage-dialog"
        aria-modal="true"
        @escape-key-down="($event.isComposing || $event.keyCode === 229) && $event.preventDefault()"
      >
        <header class="token-usage-dialog-titlebar">
          <DialogTitle class="token-usage-dialog-title">Token Usage</DialogTitle>
          <div class="token-usage-dialog-actions">
            <DialogClose as-child>
              <IconButton icon="i-codicon-close" label="Close Token Usage" />
            </DialogClose>
          </div>
        </header>
        <DialogDescription class="sr-only">
          Inspect token usage, cost breakdowns, activity history, and request logs.
        </DialogDescription>
        <TokenUsageAnalyticsTab class="token-usage-dialog-body" />
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>

<style scoped>
.token-usage-backdrop {
  background: var(--shadow);
}

.token-usage-dialog {
  position: fixed;
  top: 50%;
  left: 50%;
  z-index: 1501;
  display: flex;
  flex-direction: column;
  width: min(1280px, 86vw);
  height: min(780px, 78dvh);
  max-height: calc(100dvh - 32px);
  transform: translate(-50%, -50%);
  overflow: hidden;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--raised);
  box-shadow: 0 12px 40px var(--shadow);
}

.token-usage-dialog:focus {
  outline: none;
}

.token-usage-dialog-titlebar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 34px;
  padding: 4px 8px 4px 14px;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
}

.token-usage-dialog-title {
  margin: 0;
  color: var(--strong);
  font-size: 13px;
  font-weight: 600;
}

.token-usage-dialog-actions {
  display: flex;
  gap: 2px;
}

.token-usage-dialog-body {
  flex: 1 1 auto;
  min-height: 0;
  height: auto;
}

@media (max-width: 640px) {
  .token-usage-dialog {
    width: calc(100vw - 24px);
    height: calc(100dvh - 32px);
  }
}
</style>
