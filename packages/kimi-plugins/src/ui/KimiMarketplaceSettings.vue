<script setup lang="ts">
import { computed, ref, useId, watch } from "vue";
import { UiExtensionClient } from "@harness/extensions/ui";
import { Button, Notice } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import {
  DEFAULT_KIMI_MARKETPLACE_URL,
  KimiPluginsRpc,
  KimiPluginsStateSync,
} from "../types.ts";

const notifications = useService(UiNotificationService);
const pluginClient = useService(UiExtensionClient);
const rpc = pluginClient.rpc.use(KimiPluginsRpc);
const { marketplaceConfig } = pluginClient.stateSync.use(KimiPluginsStateSync);

const urlDraft = ref(DEFAULT_KIMI_MARKETPLACE_URL);
const checking = ref(false);
const savingAutoUpdate = ref(false);
const savingUrl = ref(false);
const urlError = ref("");
const urlErrorId = useId();
const autoUpdateDraft = ref(true);
const loading = computed(() => !marketplaceConfig.value);

watch(
  () => marketplaceConfig.value?.marketplaceUrl,
  (url) => {
    if (url) urlDraft.value = url;
  },
  { immediate: true },
);

const autoUpdate = computed(() => marketplaceConfig.value?.autoUpdate ?? true);
watch(autoUpdate, (value) => { autoUpdateDraft.value = value; }, { immediate: true });

async function perform(action: () => Promise<string>): Promise<void> {
  try {
    notifications.success(await action());
  } catch (error) {
    notifications.error(error instanceof Error ? error.message : String(error));
  }
}

async function toggleAutoUpdate(event: Event): Promise<void> {
  if (loading.value || savingAutoUpdate.value) return;
  const checked = (event.target as HTMLInputElement).checked;
  autoUpdateDraft.value = checked;
  savingAutoUpdate.value = true;
  try {
    await rpc.setMarketplaceConfig({ autoUpdate: checked });
    notifications.success(`Kimi marketplace auto-update ${checked ? "enabled" : "disabled"}`);
  } catch (error) {
    autoUpdateDraft.value = autoUpdate.value;
    notifications.error(error instanceof Error ? error.message : String(error));
  } finally {
    savingAutoUpdate.value = false;
  }
}

async function writeUrl(nextUrl: string, message: string): Promise<void> {
  if (loading.value || savingUrl.value) return;
  savingUrl.value = true;
  urlError.value = "";
  urlDraft.value = nextUrl;
  try {
    await perform(async () => {
      await rpc.setMarketplaceConfig({ marketplaceUrl: nextUrl });
      return message;
    });
  } finally {
    savingUrl.value = false;
  }
}

function saveUrl(): void {
  if (savingUrl.value) return;
  const nextUrl = urlDraft.value.trim() || DEFAULT_KIMI_MARKETPLACE_URL;
  const url = URL.parse(nextUrl);
  if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) {
    urlError.value = "Enter an HTTP or HTTPS marketplace URL.";
    return;
  }
  void writeUrl(nextUrl, "Saved Kimi marketplace URL");
}

function submitUrl(event: KeyboardEvent): void {
  if (event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  saveUrl();
}

function resetUrl(): void {
  void writeUrl(DEFAULT_KIMI_MARKETPLACE_URL, "Reset Kimi marketplace URL");
}

async function checkNow(): Promise<void> {
  if (loading.value || checking.value) return;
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
    <span v-if="loading" role="status">Loading marketplace settings…</span>
    <div class="kimi-setting-row">
      <label class="kimi-checkbox">
        <input type="checkbox" :checked="autoUpdateDraft" :disabled="loading || savingAutoUpdate" @change="toggleAutoUpdate" />
        <span>Enable automatic updates</span>
      </label>
      <Button :disabled="loading || checking" @click="checkNow">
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
        :disabled="loading || savingUrl"
        :aria-invalid="urlError ? true : undefined"
        :aria-describedby="urlError ? urlErrorId : undefined"
        @input="urlError = ''"
        @keydown.enter="submitUrl"
      />
      <Button :disabled="loading || savingUrl" @click="saveUrl">{{ savingUrl ? "Saving…" : "Save" }}</Button>
      <Button :disabled="loading || savingUrl" @click="resetUrl">Reset</Button>
    </div>
    <Notice v-if="urlError" :id="urlErrorId" severity="error">{{ urlError }}</Notice>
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
