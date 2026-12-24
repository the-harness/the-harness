<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: EditorTabs, ActionBar, Button. Adaptation: marketplace entry details and install action before installation. -->
<script setup lang="ts">
import { resolveExtensionMenu, UiExtensionClient, UiExtensionsService } from "@harness/extensions/ui";
import { computed, ref, watch } from "vue";
import { Button, Notice } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { ActionMenu, MenuAction } from "@harness/ui-menu";
import { TabContext } from "@harness/ui-tabs";
import KimiPluginDetails from "./KimiPluginDetails.vue";
import type { KimiMarketplaceDetailsTab } from "./marketplace-tab.ts";
import { KimiPluginSource, KimiPluginsRpc, KimiPluginsStateSync, type KimiMarketplaceEntry } from "../types.ts";

const plugins = useService(UiExtensionsService);
const pluginClient = useService(UiExtensionClient);
const rpc = pluginClient.rpc.use(KimiPluginsRpc);
const { marketplaceConfig } = pluginClient.stateSync.use(KimiPluginsStateSync);
const { descriptor, tab } = useService(TabContext<KimiMarketplaceDetailsTab>);

const entry = ref<KimiMarketplaceEntry>();
const loading = ref(true);
const error = ref("");
let loadSequence = 0;

const installed = computed(() =>
  plugins.extensions.value?.find(
    (item) => item.id.toLowerCase() === `kimi:${descriptor.entryId}`.toLowerCase(),
  ),
);
const menu = computed(() => installed.value && resolveExtensionMenu(plugins, installed.value));
const title = computed(() => installed.value?.name ?? entry.value?.displayName ?? descriptor.displayName);
watch(title, (value) => { tab.title = value; }, { immediate: true });
const iconUrl = computed(() => installed.value?.iconUrl ?? entry.value?.iconUrl);
const imageFailed = ref(false);
watch(iconUrl, () => { imageFailed.value = false; });
const description = computed(
  () => installed.value?.description ?? entry.value?.description ?? entry.value?.shortDescription,
);

async function loadMarketplace(): Promise<void> {
  const sequence = ++loadSequence;
  loading.value = true;
  error.value = "";
  try {
    const entries = await rpc.listMarketplace();
    if (sequence === loadSequence) entry.value = entries.find((item) => item.id.toLowerCase() === descriptor.entryId.toLowerCase());
  } catch (err) {
    if (sequence === loadSequence) error.value = err instanceof Error ? err.message : String(err);
  } finally {
    if (sequence === loadSequence) loading.value = false;
  }
}
watch(() => marketplaceConfig.value?.marketplaceUrl, () => {
  entry.value = undefined;
  void loadMarketplace();
}, { immediate: true });

async function installEntry(): Promise<void> {
  if (!entry.value || !plugins.extensions.value) return;
  await plugins.install(
    KimiPluginSource.create({
      location: entry.value.source,
      sha256sum: entry.value.sha256sum,
      displayName: entry.value.displayName,
      iconUrl: entry.value.iconUrl,
    }),
  );
}
</script>

<template>
  <article class="extension-details">
    <p v-if="loading && !installed && !entry" class="marketplace-loading" role="status">
      Loading extension details…
    </p>
    <Notice v-else-if="error && !installed && !entry" severity="error" variant="banner">
      {{ error }}
      <template #actions><Button @click="loadMarketplace">Retry</Button></template>
    </Notice>
    <template v-else-if="installed || entry">
      <header class="extension-header">
        <div class="extension-icon" aria-hidden="true">
          <img v-if="iconUrl && !imageFailed" :src="iconUrl" alt="" class="extension-icon-img" @error="imageFailed = true" />
          <span v-else class="i-codicon-extensions" />
        </div>
        <div class="extension-identity">
          <div class="extension-title">
            <h2>{{ title }}</h2>
            <span v-if="installed?.version ?? entry?.version">{{ installed?.version ?? entry?.version }}</span>
          </div>
          <code class="extension-identifier">{{ installed?.id ?? entry?.id }}</code>
          <p v-if="description" class="extension-description">{{ description }}</p>
          <div class="extension-actions" role="group" aria-label="Extension management" :aria-busy="installed && plugins.isManaging(installed.id)">
            <template v-if="installed && menu">
              <Button
                v-for="item in menu.primary"
                :key="item.id"
                variant="primary"
                :disabled="item.disabled"
                @click="plugins.perform(async () => { await item.run(); })"
              >
                {{ item.label }}
              </Button>
              <template v-for="group in menu.manage" :key="group.id">
                <template v-for="{ item, groups } in group.items" :key="item.id">
                  <Button v-if="item instanceof MenuAction" :disabled="item.disabled"
                    @click="plugins.perform(async () => { await item.run(); })">{{ item.label }}</Button>
                  <ActionMenu v-else-if="groups" :label="item.label" :groups="item.disabled ? [] : groups"
                    :on-error="error => plugins.perform(async () => { throw error; })" class="secondary-button">
                    {{ item.label }}<span class="i-codicon-chevron-down" aria-hidden="true" />
                  </ActionMenu>
                </template>
              </template>
            </template>
            <Button v-else variant="primary" :disabled="!plugins.extensions.value || !entry || plugins.isInstalling(entry.source)" @click="installEntry">
              {{ !plugins.extensions.value ? "Loading…" : entry && plugins.isInstalling(entry.source) ? "Installing…" : "Install" }}
            </Button>
          </div>
          <p v-if="installed && plugins.isManaging(installed.id)" class="extension-status" role="status">Updating extension…</p>
          <p v-else-if="installed?.state === 'loading'" class="extension-status" role="status">Loading…</p>
          <p v-else-if="installed?.state === 'disabled'" class="extension-status" role="status">Disabled</p>
        </div>
      </header>
      <section class="extension-installation">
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
        <Notice v-if="installed?.error" severity="error" variant="banner" class="extension-error">
          <pre>{{ installed.error }}</pre>
        </Notice>
      </section>
      <KimiPluginDetails v-if="installed" :extension="installed" />
    </template>
    <p v-else>Extension is unavailable.</p>
  </article>
</template>

<style scoped>
.extension-details {
  height: 100%;
  overflow: auto;
  padding: clamp(16px, 3vw, 36px);
  background: var(--bg);
}
.marketplace-loading {
  margin: 0;
  color: var(--muted);
}
.extension-header {
  display: flex;
  align-items: flex-start;
  gap: 18px;
  padding-block: 0 22px;
  border-bottom: 1px solid var(--border);
  --extension-icon-color: var(--accent);
}
.extension-icon {
  display: grid;
  flex: 0 0 auto;
  place-items: center;
  width: clamp(48px, 7vw, 80px);
  aspect-ratio: 1;
  background: transparent;
  color: var(--extension-icon-color);
  font-size: clamp(28px, 4vw, 50px);
  overflow: hidden;
}
.extension-icon-img {
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.extension-identity {
  min-width: 0;
  user-select: text;
  -webkit-user-select: text;
}
.extension-title { display: flex; align-items: baseline; flex-wrap: wrap; gap: 3px 9px; }
.extension-title h2 { margin: 0; color: var(--strong); font-size: 26px; line-height: 1.2; font-weight: 600; overflow-wrap: anywhere; }
.extension-title > span { min-width: 0; overflow-wrap: anywhere; }
.extension-title > span, .extension-identifier { color: var(--muted); font-size: 12px; }
.extension-identifier {
  display: block;
  margin-top: 4px;
  overflow-wrap: anywhere;
  user-select: text;
  -webkit-user-select: text;
}
.extension-description {
  margin: 9px 0 0;
  overflow-wrap: anywhere;
  user-select: text;
  -webkit-user-select: text;
}
.extension-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 12px;
  user-select: none;
  -webkit-user-select: none;
}
.extension-actions :deep(button) { min-width: 0; max-width: 100%; overflow-wrap: anywhere; }
.extension-status { display: flex; align-items: center; gap: 4px; margin: 8px 0 0; color: var(--modified); }
.extension-installation { padding-top: 17px; }
.extension-installation h3 { margin: 0 0 10px; color: var(--strong); font-size: 13px; font-weight: 600; }
.extension-installation dl { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 7px 18px; margin: 0; }
.extension-installation dt { color: var(--muted); }
.extension-installation dd {
  margin: 0;
  overflow-wrap: anywhere;
  user-select: text;
  -webkit-user-select: text;
}
.extension-error { margin-top: 14px; }
.extension-error pre {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
  -webkit-user-select: text;
}
</style>
