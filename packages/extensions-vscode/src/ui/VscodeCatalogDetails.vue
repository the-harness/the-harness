<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: EditorTabs, ActionBar, Button. Adaptation: local VS Code extension preview details and install action before installation. -->
<script setup lang="ts">
import { resolveExtensionMenu, UiExtensionClient, UiExtensionsService } from "@harness/extensions/ui";
import { computed, ref, watch } from "vue";
import { Button, Notice } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { ActionMenu, MenuAction } from "@harness/ui-menu";
import { TabContext } from "@harness/ui-tabs";
import type { VscodeCatalogDetailsTab } from "./catalog-tab.ts";
import VscodeExtensionDetailsView from "./VscodeExtensionDetails.vue";
import {
  toHarnessVscodeExtensionId,
  VscodeExtensionsRpc,
  type VscodeExtensionDetails,
} from "../types.ts";

const extensions = useService(UiExtensionsService);
const extensionClient = useService(UiExtensionClient);
const rpc = extensionClient.rpc.use(VscodeExtensionsRpc);
const { descriptor, tab } = useService(TabContext<VscodeCatalogDetailsTab>);

const details = ref<VscodeExtensionDetails>();
const loading = ref(true);
const error = ref("");
const installing = ref(false);
let loadSequence = 0;

const harnessId = computed(() => toHarnessVscodeExtensionId(descriptor.extensionId));
const installed = computed(() =>
  extensions.extensions.value?.find((item) => item.id.toLowerCase() === harnessId.value.toLowerCase()),
);
const menu = computed(() => installed.value && resolveExtensionMenu(extensions, installed.value));

const title = computed(() => installed.value?.name ?? details.value?.displayName ?? descriptor.displayName);
watch(title, (value) => { tab.title = value; }, { immediate: true });

const iconUrl = computed(() => installed.value?.iconUrl ?? details.value?.iconUrl);
const imageFailed = ref(false);
watch(iconUrl, () => { imageFailed.value = false; });

const version = computed(() => installed.value?.version ?? details.value?.version);
const description = computed(() => installed.value?.description ?? details.value?.description);

async function loadDetails(): Promise<void> {
  const sequence = ++loadSequence;
  loading.value = true;
  error.value = "";
  try {
    const result = await rpc.getDetails({ id: descriptor.extensionId });
    if (sequence === loadSequence) details.value = result;
  } catch (err) {
    if (sequence === loadSequence) {
      error.value = err instanceof Error ? err.message : String(err);
    }
  } finally {
    if (sequence === loadSequence) loading.value = false;
  }
}

watch(
  () => descriptor.extensionId,
  () => {
    details.value = undefined;
    void loadDetails();
  },
  { immediate: true },
);

async function installExtension(): Promise<void> {
  if (!extensions.extensions.value || installing.value) return;
  installing.value = true;
  try {
    await extensions.perform(async () => {
      await rpc.install({ id: details.value?.id ?? descriptor.extensionId });
    });
  } finally {
    installing.value = false;
  }
}
</script>

<template>
  <article class="extension-details">
    <p v-if="loading && !installed && !details" class="catalog-loading" role="status">
      Loading extension details…
    </p>
    <Notice v-else-if="error && !installed && !details" severity="error" variant="banner">
      {{ error }}
      <template #actions>
        <Button @click="loadDetails">Retry</Button>
      </template>
    </Notice>
    <template v-else-if="installed || details">
      <header class="extension-header">
        <div class="extension-icon" aria-hidden="true">
          <img
            v-if="iconUrl && !imageFailed"
            :src="iconUrl"
            alt=""
            class="extension-icon-img"
            @error="imageFailed = true"
          />
          <span v-else class="i-codicon-extensions" />
        </div>
        <div class="extension-identity">
          <div class="extension-title">
            <h2>{{ title }}</h2>
            <span v-if="version" :aria-label="`Version ${version}`">{{ version }}</span>
            <span v-if="details?.isBuiltin" class="extension-badge">Built-in</span>
          </div>
          <div class="extension-subline">
            <span v-if="details?.publisher" class="extension-publisher">{{ details.publisher }}</span>
            <code class="extension-identifier">{{ details?.id ?? descriptor.extensionId }}</code>
          </div>
          <p v-if="description" class="extension-description">{{ description }}</p>
          <div
            class="extension-actions"
            role="group"
            aria-label="Extension management"
            :aria-busy="installing || (installed && extensions.isManaging(installed.id))"
          >
            <template v-if="installed && menu">
              <Button
                v-for="item in menu.primary"
                :key="item.id"
                variant="primary"
                :disabled="item.disabled"
                :title="item.label"
                @click="extensions.perform(async () => { await item.run(); })"
              >
                {{ item.label }}
              </Button>
              <template v-for="group in menu.manage" :key="group.id">
                <template v-for="{ item, groups } in group.items" :key="item.id">
                  <Button
                    v-if="item instanceof MenuAction"
                    :disabled="item.disabled"
                    :title="item.label"
                    @click="extensions.perform(async () => { await item.run(); })"
                  >
                    {{ item.label }}
                  </Button>
                  <ActionMenu
                    v-else-if="groups"
                    :label="item.label"
                    :groups="item.disabled ? [] : groups"
                    :on-error="err => extensions.perform(async () => { throw err; })"
                    class="secondary-button"
                  >
                    {{ item.label }}<span class="i-codicon-chevron-down" aria-hidden="true" />
                  </ActionMenu>
                </template>
              </template>
            </template>
            <Button
              v-else
              variant="primary"
              :disabled="!extensions.extensions.value || installing"
              @click="installExtension"
            >
              {{ !extensions.extensions.value ? "Loading…" : installing ? "Installing…" : "Install" }}
            </Button>
          </div>
          <p v-if="installed && extensions.isManaging(installed.id)" class="extension-status" role="status">
            Updating extension…
          </p>
          <p v-else-if="installed?.state === 'loading'" class="extension-status" role="status">
            Loading…
          </p>
          <p v-else-if="installed?.state === 'disabled'" class="extension-status" role="status">
            Disabled
          </p>
        </div>
      </header>
      <Notice v-if="installed?.error" severity="error" variant="banner" class="extension-error">
        <pre>{{ installed.error }}</pre>
      </Notice>
      <VscodeExtensionDetailsView v-if="details" :details="details" :installed="installed" />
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
.catalog-loading {
  margin: 0;
  color: var(--muted);
}
.extension-header {
  display: flex;
  align-items: flex-start;
  gap: 18px;
  padding-block: 0 18px;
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
.extension-title {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 3px 9px;
}
.extension-title h2 {
  margin: 0;
  color: var(--strong);
  font-size: 26px;
  line-height: 1.2;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.extension-title > span {
  min-width: 0;
  color: var(--muted);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.extension-badge {
  padding: 1px 6px;
  border: 1px solid var(--border);
  border-radius: 10px;
  font-size: 11px;
  color: var(--muted);
}
.extension-subline {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px 10px;
  margin-top: 4px;
  font-size: 12px;
}
.extension-publisher {
  color: var(--fg);
  font-weight: 500;
}
.extension-identifier {
  color: var(--muted);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.extension-description {
  margin: 9px 0 0;
  overflow-wrap: anywhere;
}
.extension-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 12px;
  user-select: none;
  -webkit-user-select: none;
}
.extension-actions :deep(button) {
  min-width: 0;
  max-width: 100%;
  overflow-wrap: anywhere;
}
.extension-status {
  display: flex;
  align-items: center;
  gap: 4px;
  margin: 8px 0 0;
  color: var(--modified);
}
.extension-error {
  margin-top: 14px;
}
.extension-error pre {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
  -webkit-user-select: text;
}
</style>
