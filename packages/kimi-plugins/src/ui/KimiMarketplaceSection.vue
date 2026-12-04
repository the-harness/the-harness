<script setup lang="ts">
import { UiPluginClient } from "@harness/plugins/ui";
import { computed, onMounted, ref, watch } from "vue";
import type { PluginInfo } from "@harness/plugins/types";
import { Button, Pane } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { ExtensionRow, resolvePluginMenu, UiExtensionsService } from "@harness/ui-extensions";
import { UiTabsService } from "@harness/ui-workbench";
import { KimiMarketplaceDetailsTab } from "./marketplace-tab.ts";
import {
  KimiPluginSource,
  KimiPluginsRpc,
  KimiPluginsStateSync,
  type KimiMarketplaceEntry,
} from "../types.ts";

const props = defineProps<{ readonly query: string }>();

const plugins = useService(UiExtensionsService);
const tabs = useService(UiTabsService);
const pluginClient = useService(UiPluginClient);
const rpc = pluginClient.rpc.use(KimiPluginsRpc);
const { marketplaceConfig } = pluginClient.stateSync.use(KimiPluginsStateSync);

const entries = ref<readonly KimiMarketplaceEntry[]>([]);
const loading = ref(false);
const error = ref("");
const installingId = ref<string>();

const installedById = computed(() => {
  const map = new Map<string, PluginInfo>();
  for (const item of plugins.plugins.value ?? []) {
    if (item.id.startsWith("kimi:")) {
      map.set(item.id.slice("kimi:".length).toLowerCase(), item);
    }
  }
  return map;
});

const rows = computed(() => {
  const text = props.query.trim().toLowerCase();
  const visible = text
    ? entries.value.filter((entry) =>
        `${entry.displayName} ${entry.id} ${entry.shortDescription ?? ""} ${entry.description ?? ""}`
          .toLowerCase()
          .includes(text),
      )
    : entries.value;
  return visible.map((entry) => {
    const installed = installedById.value.get(entry.id.toLowerCase());
    return {
      entry,
      installed,
      menu: installed ? resolvePluginMenu(plugins, installed) : undefined,
    };
  });
});

async function loadMarketplace(): Promise<void> {
  loading.value = true;
  error.value = "";
  try {
    entries.value = await rpc.listMarketplace();
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    loading.value = false;
  }
}

function openMarketplaceEntry(entry: KimiMarketplaceEntry): void {
  tabs.open(KimiMarketplaceDetailsTab.create({ entryId: entry.id, displayName: entry.displayName }));
}

function isMarketplaceOpen(entryId: string): boolean {
  return tabs.groups.value.some(({ activeTabId }) => {
    const descriptor = activeTabId ? tabs.get(activeTabId)?.descriptor : undefined;
    return descriptor instanceof KimiMarketplaceDetailsTab && descriptor.entryId === entryId;
  });
}

async function installEntry(entry: KimiMarketplaceEntry): Promise<void> {
  installingId.value = entry.id;
  try {
    await plugins.install(
      KimiPluginSource.create({
        location: entry.source,
        sha256sum: entry.sha256sum,
        displayName: entry.displayName,
        iconUrl: entry.iconUrl,
      }),
    );
  } finally {
    installingId.value = undefined;
  }
}

onMounted(() => {
  void loadMarketplace();
});

watch(
  () => marketplaceConfig.value?.marketplaceUrl,
  (nextUrl, prevUrl) => {
    if (nextUrl && nextUrl !== prevUrl) void loadMarketplace();
  },
);
</script>

<template>
  <Pane title="Kimi Marketplace" :count="rows.length" open>
    <div v-if="loading && !entries.length" class="extensions-empty" role="status">
      Loading Kimi Marketplace…
    </div>
    <div v-else-if="error && !entries.length" class="extensions-empty marketplace-error" role="alert">
      <p>{{ error }}</p>
      <Button @click="loadMarketplace">Retry</Button>
    </div>
    <div v-else-if="!rows.length" class="extensions-empty" role="status">
      {{ query ? "No matching marketplace plugins." : "No marketplace plugins available." }}
    </div>
    <ul v-else class="extension-list">
      <template v-for="{ entry, installed, menu } in rows" :key="entry.id">
        <ExtensionRow
          v-if="installed && menu"
          :name="installed.name"
          :description="installed.description"
          :state="installed.state"
          :source-label="installed.source.label()"
          :icon-class="installed.source.icon()"
          :image-url="installed.iconUrl || entry.iconUrl"
          :selected="plugins.isOpen(installed.id)"
          :primary="menu.primary"
          :manage="menu.manage"
          @select="plugins.open(installed)"
        />
        <ExtensionRow
          v-else
          :name="entry.displayName"
          :description="entry.shortDescription || entry.description || entry.id"
          source-label="Kimi Plugin"
          icon-class="i-codicon-extensions"
          :image-url="entry.iconUrl"
          :selected="isMarketplaceOpen(entry.id)"
          @select="openMarketplaceEntry(entry)"
        >
          <template #actions>
            <Button
              variant="primary"
              :disabled="installingId === entry.id"
              @click="installEntry(entry)"
            >
              {{ installingId === entry.id ? "Installing…" : "Install" }}
            </Button>
          </template>
        </ExtensionRow>
      </template>
    </ul>
  </Pane>
</template>

<style scoped>
.extension-list { margin: 0; padding: 0; list-style: none; }
.extensions-empty { padding: 8px 12px 10px 20px; color: var(--muted); overflow-wrap: anywhere; }
.marketplace-error { color: var(--red); display: flex; flex-direction: column; align-items: flex-start; gap: 8px; }
.marketplace-error p { margin: 0; }
</style>
