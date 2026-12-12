<script setup lang="ts">
import { UiExtensionClient } from "@harness/extensions/ui";
import { computed, onMounted, ref, watch } from "vue";
import type { ExtensionInfo } from "@harness/extensions/types";
import { Button, Notice, Pane } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { ExtensionRow, resolveExtensionMenu, UiExtensionsService } from "@harness/ui-extensions";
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
const pluginClient = useService(UiExtensionClient);
const rpc = pluginClient.rpc.use(KimiPluginsRpc);
const { marketplaceConfig } = pluginClient.stateSync.use(KimiPluginsStateSync);

const entries = ref<readonly KimiMarketplaceEntry[]>([]);
const loading = ref(false);
const error = ref("");
let loadSequence = 0;

function status(plugin: ExtensionInfo): string {
  switch (plugin.state) {
    case "loading": return "Loading…";
    case "disabled": return "Disabled";
    case "failed": return plugin.activeVersion ? `Load failed · using ${plugin.activeVersion}` : "Load failed";
    default: return plugin.description ?? "";
  }
}

const installedById = computed(() => {
  const map = new Map<string, ExtensionInfo>();
  for (const item of plugins.extensions.value ?? []) {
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
        `${installedById.value.get(entry.id.toLowerCase())?.name ?? ""} ${entry.displayName} ${entry.id} ${entry.shortDescription ?? ""} ${entry.description ?? ""}`
          .toLowerCase()
          .includes(text),
      )
    : entries.value;
  return visible.map((entry) => {
    const installed = installedById.value.get(entry.id.toLowerCase());
    return {
      entry,
      installed,
      menu: installed ? resolveExtensionMenu(plugins, installed) : undefined,
    };
  });
});

async function loadMarketplace(): Promise<void> {
  const sequence = ++loadSequence;
  loading.value = true;
  error.value = "";
  try {
    const result = await rpc.listMarketplace();
    if (sequence === loadSequence) entries.value = result;
  } catch (err) {
    if (sequence === loadSequence) error.value = err instanceof Error ? err.message : String(err);
  } finally {
    if (sequence === loadSequence) loading.value = false;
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
  if (!plugins.plugins.value) return;
  await plugins.install(
    KimiPluginSource.create({
      location: entry.source,
      sha256sum: entry.sha256sum,
      displayName: entry.displayName,
      iconUrl: entry.iconUrl,
    }),
  );
}

onMounted(() => {
  void loadMarketplace();
});

watch(
  () => marketplaceConfig.value?.marketplaceUrl,
  (nextUrl, prevUrl) => {
    if (nextUrl && nextUrl !== prevUrl) {
      entries.value = [];
      void loadMarketplace();
    }
  },
);
</script>

<template>
  <Pane title="Kimi Marketplace" :count="rows.length" open>
    <Notice v-if="error" severity="error" variant="banner" class="extensions-empty marketplace-error">
      {{ error }}
      <template #actions><Button :disabled="loading" @click="loadMarketplace">Retry</Button></template>
    </Notice>
    <div v-if="loading && !entries.length" class="extensions-empty" role="status">
      Loading Kimi Marketplace…
    </div>
    <div v-else-if="!rows.length && !error" class="extensions-empty" role="status">
      {{ query ? "No matching marketplace plugins." : "No marketplace plugins available." }}
    </div>
    <ul v-else-if="rows.length" class="extension-list">
      <template v-for="{ entry, installed, menu } in rows" :key="entry.id">
        <ExtensionRow
          v-if="installed && menu"
          :name="installed.name"
          :description="status(installed)"
          :state="installed.state"
          :source-label="installed.source.label()"
          :icon-class="installed.source.icon()"
          :image-url="installed.iconUrl || entry.iconUrl"
          :selected="plugins.isOpen(installed.id) || isMarketplaceOpen(entry.id)"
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
              :disabled="!plugins.plugins.value || plugins.isInstalling(entry.source)"
              @click="installEntry(entry)"
            >
              {{ !plugins.plugins.value ? "Loading…" : plugins.isInstalling(entry.source) ? "Installing…" : "Install" }}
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
</style>
