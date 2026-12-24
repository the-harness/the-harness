<script setup lang="ts">
import type { BrowserSessionController } from "@harness/browser-proxy/ui";
import { useOptionalService } from "@harness/ui-di";
import { UiSettingsService } from "@harness/ui-settings";
import { browserAccountsTab, browserImportContextHost } from "./dialog-state.ts";

const props = defineProps<{
  readonly session: BrowserSessionController;
}>();

const settings = useOptionalService(UiSettingsService);

function openBrowserAccounts(): void {
  let host: string | null = null;
  const rawUrl = props.session.url.value;
  if (rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        host = parsed.hostname;
      }
    } catch {
      host = null;
    }
  }
  browserImportContextHost.value = host;
  browserAccountsTab.value = "import";
  settings?.open("browser-accounts");
}
</script>

<template>
  <button
    v-if="settings"
    type="button"
    class="harness-auth-toolbar-btn"
    title="Chrome Import & Saved Logins"
    aria-label="Chrome Import & Saved Logins"
    @click="openBrowserAccounts"
  >
    <span class="i-codicon-key" aria-hidden="true" />
  </button>
  <slot />
</template>

<style scoped>
.harness-auth-toolbar-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border-radius: 3px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--h-fg);
  font-size: 15px;
  cursor: pointer;
}

.harness-auth-toolbar-btn:hover {
  background: var(--h-hover);
  color: var(--h-strong);
}
</style>
