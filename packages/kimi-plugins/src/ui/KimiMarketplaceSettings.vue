<script setup lang="ts">
import { computed, ref, watchEffect } from "vue";
import { UiPluginClient } from "@harness/plugins/ui";
import { Button } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import {
  DEFAULT_KIMI_MARKETPLACE_URL,
  KimiPluginsRpc,
  KimiPluginsStateSync,
} from "../types.ts";

const notifications = useService(UiNotificationService);
const pluginClient = useService(UiPluginClient);
const rpc = pluginClient.rpc.use(KimiPluginsRpc);
const { marketplaceConfig } = pluginClient.stateSync.use(KimiPluginsStateSync);

const urlDraft = ref(DEFAULT_KIMI_MARKETPLACE_URL);
const checking = ref(false);

watchEffect(() => {
  if (marketplaceConfig.value?.marketplaceUrl) {
    urlDraft.value = marketplaceConfig.value.marketplaceUrl;
  }
});

const autoUpdate = computed(() => marketplaceConfig.value?.autoUpdate ?? true);

async function perform(action: () => Promise<string>): Promise<void> {
  try {
    notifications.success(await action());
  } catch (error) {
    notifications.error(error instanceof Error ? error.message : String(error));
  }
}

function toggleAutoUpdate(event: Event): void {
  const checked = (event.target as HTMLInputElement).checked;
  void perform(async () => {
    await rpc.setMarketplaceConfig({ autoUpdate: checked });
    return `Kimi marketplace auto-update ${checked ? "enabled" : "disabled"}`;
  });
}

function saveUrl(): void {
  const nextUrl = urlDraft.value.trim() || DEFAULT_KIMI_MARKETPLACE_URL;
  urlDraft.value = nextUrl;
  void perform(async () => {
    await rpc.setMarketplaceConfig({ marketplaceUrl: nextUrl });
    return "Saved Kimi marketplace URL";
  });
}

function resetUrl(): void {
  urlDraft.value = DEFAULT_KIMI_MARKETPLACE_URL;
  void perform(async () => {
    await rpc.setMarketplaceConfig({ marketplaceUrl: DEFAULT_KIMI_MARKETPLACE_URL });
    return "Reset Kimi marketplace URL";
  });
}

async function checkNow(): Promise<void> {
  checking.value = true;
  try {
    await perform(async () => {
      const updated = await rpc.checkMarketplaceUpdates();
      return updated > 0
        ? `Updated ${updated} Kimi plugin${updated > 1 ? "s" : ""}`
        : "All Kimi plugins are up to date";
    });
  } finally {
    checking.value = false;
  }
}
</script>

<template>
  <div class="setting">
    <strong>Kimi Plugin Marketplace: Auto Update</strong>
    <span>Automatically check and install updates from the Kimi plugin marketplace on startup.</span>
    <div class="kimi-setting-row">
      <label class="kimi-checkbox">
        <input type="checkbox" :checked="autoUpdate" @change="toggleAutoUpdate" />
        <span>Enable automatic updates</span>
      </label>
      <Button :disabled="checking" @click="checkNow">
        {{ checking ? "Checking…" : "Check Now" }}
      </Button>
    </div>
  </div>
  <div class="setting">
    <strong>Kimi Plugin Marketplace: URL</strong>
    <span>Marketplace catalog endpoint used to browse and auto-update Kimi plugins.</span>
    <div class="kimi-setting-row">
      <input
        v-model="urlDraft"
        type="url"
        class="kimi-url-input"
        aria-label="Kimi Plugin Marketplace URL"
        @keydown.enter="saveUrl"
      />
      <Button @click="saveUrl">Save</Button>
      <Button @click="resetUrl">Reset</Button>
    </div>
  </div>
</template>

<style scoped>
.kimi-setting-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.kimi-checkbox {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.kimi-url-input {
  flex: 1 1 280px;
  min-width: 200px;
  padding: 4px 8px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--bg);
  color: var(--fg);
}
</style>
