<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: EditorTabs, ActionBar, Button. Adaptation: marketplace entry details and install action before installation. -->
<script setup lang="ts">
import { UiPluginClient } from "@harness/plugins/ui";
import { computed, onMounted, ref } from "vue";
import { Button, Notice } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { resolvePluginMenu, UiExtensionsService } from "@harness/ui-extensions";
import { MenuAction } from "@harness/ui-menu";
import { TabContext } from "@harness/ui-workbench";
import KimiPluginDetails from "./KimiPluginDetails.vue";
import type { KimiMarketplaceDetailsTab } from "./marketplace-tab.ts";
import { KimiPluginSource, KimiPluginsRpc, type KimiMarketplaceEntry } from "../types.ts";

const plugins = useService(UiExtensionsService);
const pluginClient = useService(UiPluginClient);
const rpc = pluginClient.rpc.use(KimiPluginsRpc);
const { descriptor } = useService(TabContext<KimiMarketplaceDetailsTab>);

const entry = ref<KimiMarketplaceEntry>();
const loading = ref(true);
const installing = ref(false);

const installed = computed(() =>
  plugins.plugins.value?.find(
    (item) => item.id.toLowerCase() === `kimi:${descriptor.entryId}`.toLowerCase(),
  ),
);
const menu = computed(() => installed.value && resolvePluginMenu(plugins, installed.value));
const title = computed(() => installed.value?.name ?? entry.value?.displayName ?? descriptor.displayName);
const iconUrl = computed(() => installed.value?.iconUrl ?? entry.value?.iconUrl);
const description = computed(
  () => installed.value?.description ?? entry.value?.description ?? entry.value?.shortDescription,
);

onMounted(async () => {
  try {
    const entries = await rpc.listMarketplace();
    entry.value = entries.find((item) => item.id.toLowerCase() === descriptor.entryId.toLowerCase());
  } finally {
    loading.value = false;
  }
});

async function installEntry(): Promise<void> {
  if (!entry.value) return;
  installing.value = true;
  try {
    await plugins.install(
      KimiPluginSource.create({
        location: entry.value.source,
        sha256sum: entry.value.sha256sum,
        displayName: entry.value.displayName,
        iconUrl: entry.value.iconUrl,
      }),
    );
  } finally {
    installing.value = false;
  }
}
</script>

<template>
  <article class="plugin-details">
    <p v-if="loading && !installed && !entry" class="marketplace-loading" role="status">
      Loading extension details…
    </p>
    <template v-else-if="installed || entry">
      <header class="plugin-header">
        <div class="plugin-icon" aria-hidden="true">
          <img v-if="iconUrl" :src="iconUrl" alt="" class="plugin-icon-img" />
          <span v-else class="i-codicon-extensions" />
        </div>
        <div class="plugin-identity">
          <div class="plugin-title">
            <h2>{{ title }}</h2>
            <span v-if="installed?.version ?? entry?.version">{{ installed?.version ?? entry?.version }}</span>
          </div>
          <code class="plugin-identifier">{{ installed?.id ?? entry?.id }}</code>
          <p v-if="description" class="plugin-description">{{ description }}</p>
          <div class="plugin-actions" role="group" aria-label="Extension management">
            <template v-if="installed && menu">
              <Button
                v-for="item in menu.primary"
                :key="item.id"
                variant="primary"
                :disabled="item.disabled"
                @click="item.run()"
              >
                {{ item.label }}
              </Button>
              <template v-for="group in menu.manage" :key="group.id">
                <Button
                  v-for="{ item } in group.items"
                  :key="item.id"
                  :disabled="item.disabled"
                  @click="item instanceof MenuAction && item.run()"
                >
                  {{ item.label }}
                </Button>
              </template>
            </template>
            <Button v-else variant="primary" :disabled="installing" @click="installEntry">
              {{ installing ? "Installing…" : "Install" }}
            </Button>
          </div>
          <p v-if="installed?.state === 'loading'" class="plugin-status" role="status">Loading…</p>
        </div>
      </header>
      <section class="plugin-installation">
        <h3>{{ installed ? "Installation" : "Marketplace" }}</h3>
        <dl>
          <dt>Source</dt>
          <dd><code>{{ installed ? installed.source.reference() : entry?.source }}</code></dd>
          <template v-if="installed">
            <dt>Active version</dt>
            <dd>{{ installed.activeVersion ?? "Inactive" }}</dd>
          </template>
          <template v-else>
            <dt v-if="entry?.platforms?.length">Platforms</dt>
            <dd v-if="entry?.platforms?.length">{{ entry.platforms.join(", ") }}</dd>
            <dt v-if="entry?.clients?.length">Clients</dt>
            <dd v-if="entry?.clients?.length">{{ entry.clients.join(", ") }}</dd>
          </template>
        </dl>
        <Notice v-if="installed?.error" severity="error" variant="banner" class="plugin-error">
          <pre>{{ installed.error }}</pre>
        </Notice>
      </section>
      <KimiPluginDetails v-if="installed" :plugin="installed" />
    </template>
    <p v-else>Extension is unavailable.</p>
  </article>
</template>

<style scoped>
.plugin-details {
  height: 100%;
  overflow: auto;
  padding: clamp(16px, 3vw, 36px);
  background: var(--bg);
}
.marketplace-loading {
  margin: 0;
  color: var(--muted);
}
.plugin-header {
  display: flex;
  align-items: flex-start;
  gap: 18px;
  padding-block: 0 22px;
  border-bottom: 1px solid var(--border);
  --plugin-icon-color: var(--accent);
}
.plugin-icon {
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  width: clamp(48px, 7vw, 80px);
  aspect-ratio: 1;
  background: color-mix(in srgb, var(--plugin-icon-color) 13%, var(--bg));
  color: var(--plugin-icon-color);
  border-radius: 12px;
  font-size: clamp(28px, 4vw, 50px);
  overflow: hidden;
}
.plugin-icon-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.plugin-identity { min-width: 0; }
.plugin-title { display: flex; align-items: baseline; flex-wrap: wrap; gap: 3px 9px; }
.plugin-title h2 { margin: 0; color: var(--strong); font-size: 26px; line-height: 1.2; font-weight: 600; overflow-wrap: anywhere; }
.plugin-title > span, .plugin-identifier { color: var(--muted); font-size: 12px; }
.plugin-identifier { display: block; margin-top: 4px; overflow-wrap: anywhere; }
.plugin-description { margin: 9px 0 0; overflow-wrap: anywhere; }
.plugin-actions { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 12px; }
.plugin-status { display: flex; align-items: center; gap: 4px; margin: 8px 0 0; color: var(--modified); }
.plugin-installation { padding-top: 17px; }
.plugin-installation h3 { margin: 0 0 10px; color: var(--strong); font-size: 13px; font-weight: 600; }
.plugin-installation dl { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 7px 18px; margin: 0; }
.plugin-installation dt { color: var(--muted); }
.plugin-installation dd { margin: 0; overflow-wrap: anywhere; }
.plugin-error { margin-top: 14px; }
.plugin-error pre { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
