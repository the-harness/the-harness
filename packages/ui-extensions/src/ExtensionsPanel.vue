<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: Pane, InputBox, List, Toolbar. Adaptation: installed extension cards and a filter limited to this Harness host. -->
<script setup lang="ts">
import { computed, ref } from "vue";
import type { ExtensionInfo } from "@harness/extensions/types";
import { IconButton, Pane } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import ExtensionRow from "./ExtensionRow.vue";
import { resolveExtensionMenu } from "./menus.ts";
import { UiExtensionsService } from "./service.ts";

const extensions = useService(UiExtensionsService);
const { extensions: items, working } = extensions;
const query = ref("");
const searchInput = ref<HTMLInputElement>();
const filtered = computed(() => {
  const text = query.value.trim().toLowerCase();
  return (items.value ?? []).filter((item) =>
    `${item.name} ${item.id} ${item.description ?? ""}`.toLowerCase().includes(text),
  );
});
const menus = computed(() => new Map(filtered.value.map((extension) => [extension.id, resolveExtensionMenu(extensions, extension)])));

function clearSearch() {
  query.value = "";
  searchInput.value?.focus();
}

function status(extension: ExtensionInfo): string {
  switch (extension.state) {
    case "loading": return "Loading…";
    case "disabled": return "Disabled";
    case "failed": return extension.activeVersion ? `Load failed · using ${extension.activeVersion}` : "Load failed";
    default: return extension.description ?? "";
  }
}
</script>

<template>
  <section class="panel-fill extensions-panel">
    <div class="extensions-search">
      <div class="extensions-search-field">
        <input ref="searchInput" v-model="query" type="search" aria-label="Search installed extensions" placeholder="Search installed extensions">
        <IconButton icon="i-codicon-clear-all" label="Clear Extensions Search Results" :disabled="!query" @click="clearSearch" />
      </div>
    </div>
    <div class="extension-sections">
      <Pane :title="extensions.host ? `Installed · ${extensions.host}` : 'Installed'" :count="filtered.length" open>
        <div v-if="!filtered.length" class="extensions-empty" role="status">
          {{ !items ? "Loading extensions…" : working ? "Preparing extension…" : query ? "No matching extensions." : "No installed extensions." }}
        </div>
        <ul v-else class="extension-list">
          <ExtensionRow
            v-for="extension in filtered"
            :key="extension.id"
            :name="extension.name"
            :description="status(extension)"
            :state="extension.state"
            :source-label="extension.source.label()"
            :icon-class="extension.source.icon()"
            :image-url="extension.iconUrl"
            :selected="extensions.isOpen(extension.id)"
            :primary="menus.get(extension.id)!.primary"
            :manage="menus.get(extension.id)!.manage"
            @select="extensions.open(extension)"
          />
        </ul>
      </Pane>
      <component v-for="(Section, index) in extensions.panelSections" :key="index" :is="Section" :query="query" />
    </div>
  </section>
</template>

<style scoped>
.extensions-panel { background: var(--surface); }
.extension-sections { flex: 1; min-height: 0; overflow: auto; }
.extension-sections :deep(.pane-heading) {
  gap: 2px;
  padding-inline: 2px 12px;
}
.extension-sections :deep(.count-badge) {
  background: var(--vscode-badge-background, color-mix(in srgb, var(--surface), var(--fg) 17%));
  color: var(--vscode-badge-foreground, var(--strong));
}
.extension-list { margin: 0; padding: 0; list-style: none; }
.extensions-search { flex-shrink: 0; padding: 4px 12px 8px 20px; }
.extensions-search-field {
  display: flex;
  align-items: center;
  gap: 2px;
  height: 26px;
  padding: 2px 2px 2px 6px;
  border: 1px solid var(--vscode-input-border, var(--control-border));
  border-radius: 2px;
  background: var(--vscode-input-background, var(--input));
  color: var(--vscode-input-foreground, var(--fg));
}
.extensions-search-field:focus-within {
  outline: 1px solid var(--vscode-focusBorder, var(--selection-border));
  outline-offset: -1px;
}
.extensions-search-field :deep(.icon-button) {
  width: 20px;
  height: 20px;
  padding: 2px;
  border-radius: 2px;
}
.extensions-search input {
  flex: 1;
  min-width: 0;
  height: 20px;
  line-height: 20px;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: inherit;
  font-size: 13px;
}
.extensions-search input::placeholder { color: var(--vscode-input-placeholderForeground, var(--subtle)); }
.extensions-search input:focus-visible { outline: none; }
.extensions-search input::-webkit-search-cancel-button { appearance: none; }
.extensions-empty { padding: 8px 12px 10px 20px; color: var(--muted); overflow-wrap: anywhere; }
</style>
