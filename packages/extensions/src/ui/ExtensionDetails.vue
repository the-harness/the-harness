<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: EditorTabs, ActionBar, Button. Adaptation: extension identity and management actions above host-specific installation details. -->
<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { Button, Notice } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { ActionMenu, MenuAction } from "@harness/ui-menu";
import { TabContext } from "@harness/ui-tabs";
import type { ExtensionDetailsTab } from "./details-tab.ts";
import { actionTooltip, resolveExtensionMenu } from "./menus.ts";
import { UiExtensionsService } from "./service.ts";

const extensions = useService(UiExtensionsService);
const { descriptor, tab } = useService(TabContext<ExtensionDetailsTab>);
const extension = computed(() => extensions.extensions.value?.find((item) => item.id === descriptor.extensionId));
watch(() => extension.value?.name, (name) => { if (name) tab.title = name; }, { immediate: true });
const busy = computed(() => extension.value?.state === "loading");
const menu = computed(() => extension.value && resolveExtensionMenu(extensions, extension.value));
const imageFailed = ref(false);
watch(() => extension.value?.iconUrl, () => { imageFailed.value = false; });

const sourceReference = computed(() => extension.value?.source.reference() ?? "");
const identifier = computed(() => {
  if (!extension.value) return "";
  return sourceReference.value && !/[\\/]/.test(sourceReference.value)
    ? sourceReference.value
    : extension.value.id;
});
const showSourceReference = computed(() => Boolean(sourceReference.value) && sourceReference.value !== identifier.value);
const showActiveVersion = computed(() => Boolean(extension.value) && extension.value!.activeVersion !== extension.value!.version);
const showInstallation = computed(() => showSourceReference.value || showActiveVersion.value);
</script>

<template>
  <article class="extension-details">
    <template v-if="extension">
      <header class="extension-header">
        <div class="extension-icon" aria-hidden="true">
          <img v-if="extension.iconUrl && !imageFailed" :src="extension.iconUrl" alt="" class="extension-icon-img" @error="imageFailed = true" />
          <span v-else :class="extension.source.icon()" />
        </div>
        <div class="extension-identity">
          <div class="extension-title">
            <h2>{{ extension.name }}</h2>
            <span :aria-label="`Installed version ${extension.version}`">{{ extension.version }}</span>
          </div>
          <div class="extension-meta">
            <code v-if="identifier" class="extension-identifier">{{ identifier }}</code>
            <span class="extension-source-label">{{ extension.source.label() }}</span>
          </div>
          <p v-if="extension.description" class="extension-description">{{ extension.description }}</p>
          <div class="extension-actions" role="group" aria-label="Extension management" :aria-busy="extensions.isManaging(extension.id)">
            <Button v-for="item in menu?.primary" :key="item.id" variant="primary"
              :disabled="item.disabled" :title="actionTooltip(item)"
              @click="extensions.perform(async () => { await item.run(); })">{{ item.label }}</Button>
            <template v-for="group in menu?.manage" :key="group.id">
              <template v-for="{ item, groups } in group.items" :key="item.id">
                <Button v-if="item instanceof MenuAction" :disabled="item.disabled" :title="actionTooltip(item)"
                  @click="extensions.perform(async () => { await item.run(); })">{{ item.label }}</Button>
                <ActionMenu v-else-if="groups" :label="item.label" :groups="item.disabled ? [] : groups"
                  :on-error="error => extensions.perform(async () => { throw error; })" class="secondary-button">
                  {{ item.label }}<span class="i-codicon-chevron-down" aria-hidden="true" />
                </ActionMenu>
              </template>
            </template>
          </div>
          <p v-if="extensions.isManaging(extension.id)" class="extension-status" role="status">Updating extension…</p>
          <p v-else-if="busy" class="extension-status" role="status">Loading…</p>
          <p v-else-if="extension.state === 'disabled'" class="extension-status" role="status">Disabled</p>
        </div>
      </header>
      <Notice v-if="extension.error" severity="error" variant="banner" class="extension-error">
        <pre>{{ extension.error }}</pre>
      </Notice>
      <section v-if="showInstallation" class="extension-installation">
        <dl>
          <template v-if="showSourceReference">
            <dt>Source</dt>
            <dd><code>{{ sourceReference }}</code></dd>
          </template>
          <template v-if="showActiveVersion">
            <dt>Active version</dt>
            <dd>{{ extension.activeVersion ?? 'Inactive' }}</dd>
          </template>
        </dl>
      </section>
      <component v-for="(Section, index) in extensions.detailSections" :key="index" :is="Section" :extension="extension" />
    </template>
    <p v-else-if="!extensions.extensions.value" role="status">Loading extension details…</p>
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
.extension-title > span, .extension-identifier, .extension-source-label { color: var(--muted); font-size: 12px; }
.extension-meta { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 8px; margin-top: 4px; }
.extension-identifier {
  overflow-wrap: anywhere;
  user-select: text;
  -webkit-user-select: text;
}
.extension-source-label {
  padding: 0 5px;
  border-radius: 3px;
  background: color-mix(in srgb, var(--surface), var(--fg) 8%);
  font-size: 11px;
  line-height: 17px;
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
.extension-installation { padding-top: 14px; }
.extension-installation dl { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 6px 16px; margin: 0; font-size: 12px; }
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
