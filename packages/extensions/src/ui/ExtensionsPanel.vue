<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: Pane, InputBox, List, Toolbar. Adaptation: installed extension cards and a filter limited to this Harness host. -->
<script setup lang="ts">
import { computed, ref } from "vue";
import type { ExtensionInfo } from "../types.ts";
import { IconButton, Pane, SearchInput } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import ExtensionRow from "./ExtensionRow.vue";
import { resolveExtensionMenu } from "./menus.ts";
import { UiExtensionsService } from "./service.ts";

const extensions = useService(UiExtensionsService);
const { extensions: items, working } = extensions;
const query = ref("");
const searchInput = ref<InstanceType<typeof SearchInput>>();
function parseQuery(raw: string): { onlyEnabled: boolean; onlyDisabled: boolean; text: string; terms: readonly string[] } {
  let onlyEnabled = false;
  let onlyDisabled = false;
  const terms: string[] = [];
  for (const token of raw.trim().split(/\s+/)) {
    if (!token) continue;
    const lower = token.toLowerCase();
    if (lower === "@installed") continue;
    if (lower === "@enabled") { onlyEnabled = true; continue; }
    if (lower === "@disabled") { onlyDisabled = true; continue; }
    terms.push(lower);
  }
  return { onlyEnabled, onlyDisabled, text: terms.join(" "), terms };
}

function matchRank(item: ExtensionInfo, text: string, terms: readonly string[]): number {
  if (!text) return 0;
  const name = item.name.toLowerCase();
  const id = item.id.toLowerCase();
  const reference = item.source.reference().toLowerCase();
  const description = (item.description ?? "").toLowerCase();
  if (name === text || id === text || reference === text) return 0;
  if (name.startsWith(text) || id.startsWith(text) || reference.startsWith(text)) return 1;
  if (name.includes(text) || id.includes(text) || reference.includes(text)) return 2;
  if (description.includes(text)) return 3;
  const haystack = `${name} ${id} ${reference} ${description}`;
  if (terms.length > 1 && terms.every((term) => haystack.includes(term))) return 4;
  return -1;
}

const filtered = computed(() => {
  const { onlyEnabled, onlyDisabled, text, terms } = parseQuery(query.value);
  const matched: Array<{ item: ExtensionInfo; rank: number }> = [];
  for (const item of items.value ?? []) {
    if (onlyEnabled && !item.enabled) continue;
    if (onlyDisabled && item.enabled) continue;
    const rank = matchRank(item, text, terms);
    if (rank >= 0) matched.push({ item, rank });
  }
  if (text) matched.sort((a, b) => a.rank - b.rank);
  return matched.map(({ item }) => item);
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
      <SearchInput ref="searchInput" v-model="query" aria-label="Search extensions" placeholder="Search extensions">
        <template #actions>
          <IconButton icon="i-codicon-clear-all" label="Clear Extensions Search Results" :disabled="!query" @click="clearSearch" />
        </template>
      </SearchInput>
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
            :version="extension.version"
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
.extensions-search { flex-shrink: 0; padding: 4px var(--view-gutter-end, 12px) 8px var(--view-gutter-start, 20px); }
.extensions-empty { padding: 8px 12px 10px 20px; color: var(--muted); overflow-wrap: anywhere; }
</style>
