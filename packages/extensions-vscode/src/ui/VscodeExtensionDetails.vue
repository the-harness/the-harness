<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: EditorTabs, ActionBar, List. Adaptation: tabbed VS Code extension details (Details, Feature Contributions, Dependencies, Changelog). -->
<script setup lang="ts">
import { UiExtensionClient, UiExtensionsService } from "@harness/extensions/ui";
import type { ExtensionInfo } from "@harness/extensions/types";
import { computed, onMounted, ref, watch } from "vue";
import { useService } from "@harness/ui-di";
import { MarkdownView } from "@harness/ui-markdown";
import { UiTabsService } from "@harness/ui-tabs";
import { VscodeCatalogDetailsTab } from "./catalog-tab.ts";
import {
  fromHarnessVscodeExtensionId,
  VscodeExtensionSource,
  VscodeExtensionsRpc,
  type VscodeCatalogEntry,
  type VscodeExtensionDetails,
} from "../types.ts";

type DetailTab = "details" | "contributions" | "dependencies" | "changelog";

interface DependencyRow {
  readonly id: string;
  readonly displayName: string;
  readonly status: "installed" | "disabled" | "available" | "missing";
  readonly installed?: ExtensionInfo;
  readonly catalogEntry?: VscodeCatalogEntry;
}

const props = defineProps<{
  readonly details: VscodeExtensionDetails;
  readonly installed?: ExtensionInfo;
}>();

const extensions = useService(UiExtensionsService);
const tabs = useService(UiTabsService);
const extensionClient = useService(UiExtensionClient);
const rpc = extensionClient.rpc.use(VscodeExtensionsRpc);

const activeTab = ref<DetailTab>("details");
const catalogById = ref<ReadonlyMap<string, VscodeCatalogEntry>>(new Map());

watch(
  () => props.details.id,
  () => {
    if (activeTab.value === "changelog" && !props.details.changelog) {
      activeTab.value = "details";
    }
  },
);

onMounted(async () => {
  try {
    const entries = await rpc.listCatalog();
    const map = new Map<string, VscodeCatalogEntry>();
    for (const entry of entries) {
      map.set(entry.id.toLowerCase(), entry);
    }
    catalogById.value = map;
  } catch {
    // Catalog lookup is best-effort for dependency status resolution.
  }
});

const installedById = computed(() => {
  const map = new Map<string, ExtensionInfo>();
  for (const item of extensions.extensions.value ?? []) {
    const vscodeId = fromHarnessVscodeExtensionId(item.id);
    if (vscodeId) map.set(vscodeId.toLowerCase(), item);
  }
  return map;
});

const contributionsCount = computed(() => {
  const c = props.details.contributions;
  return (
    c.commands.length +
    c.settings.length +
    c.views.length +
    c.languages.length +
    c.themes.length +
    c.keybindings.length
  );
});

const dependenciesCount = computed(
  () => props.details.extensionDependencies.length + props.details.extensionPack.length,
);

function resolveDependencyRow(rawId: string): DependencyRow {
  const key = rawId.toLowerCase();
  const installedExt = installedById.value.get(key);
  const catalogEntry = catalogById.value.get(key);
  if (installedExt) {
    return {
      id: rawId,
      displayName: installedExt.name,
      status: installedExt.enabled ? "installed" : "disabled",
      installed: installedExt,
      catalogEntry,
    };
  }
  if (catalogEntry) {
    return {
      id: catalogEntry.id,
      displayName: catalogEntry.displayName,
      status: "available",
      catalogEntry,
    };
  }
  return {
    id: rawId,
    displayName: rawId,
    status: "missing",
  };
}

const dependencyRows = computed(() => props.details.extensionDependencies.map(resolveDependencyRow));
const packRows = computed(() => props.details.extensionPack.map(resolveDependencyRow));

const dependentRows = computed<readonly DependencyRow[]>(() => {
  const targetKey = props.details.id.toLowerCase();
  const all = extensions.extensions.value ?? [];
  const results: DependencyRow[] = [];
  for (const candidate of all) {
    if (!(candidate.source instanceof VscodeExtensionSource)) continue;
    if (candidate.source.extensionId.toLowerCase() === targetKey) continue;
    const deps = candidate.dependencies ? Object.keys(candidate.dependencies) : [];
    if (!deps.some((dep) => dep.toLowerCase() === targetKey)) continue;
    results.push({
      id: candidate.source.extensionId,
      displayName: candidate.name,
      status: candidate.enabled ? "installed" : "disabled",
      installed: candidate,
    });
  }
  return results;
});

function openDependency(row: DependencyRow): void {
  if (row.installed) {
    extensions.open(row.installed);
    return;
  }
  if (row.catalogEntry) {
    tabs.open(
      VscodeCatalogDetailsTab.create({
        extensionId: row.catalogEntry.id,
        displayName: row.catalogEntry.displayName,
      }),
    );
  }
}

function statusLabel(status: DependencyRow["status"]): string {
  switch (status) {
    case "installed": return "Installed";
    case "disabled": return "Disabled";
    case "available": return "Available";
    case "missing": return "Missing";
  }
}

function formatKeybinding(kb: { readonly key?: string; readonly mac?: string }): string {
  if (kb.mac && kb.key && kb.mac !== kb.key) return `${kb.key} (macOS: ${kb.mac})`;
  return kb.mac ?? kb.key ?? "—";
}
</script>

<template>
  <section class="vscode-details">
    <nav class="vscode-tabs" role="tablist" aria-label="Extension details sections">
      <button
        type="button"
        role="tab"
        class="vscode-tab"
        :aria-selected="activeTab === 'details'"
        @click="activeTab = 'details'"
      >
        Details
      </button>
      <button
        type="button"
        role="tab"
        class="vscode-tab"
        :aria-selected="activeTab === 'contributions'"
        @click="activeTab = 'contributions'"
      >
        Feature Contributions
        <span v-if="contributionsCount > 0" class="vscode-tab-count">{{ contributionsCount }}</span>
      </button>
      <button
        type="button"
        role="tab"
        class="vscode-tab"
        :aria-selected="activeTab === 'dependencies'"
        @click="activeTab = 'dependencies'"
      >
        Dependencies
        <span v-if="dependenciesCount > 0" class="vscode-tab-count">{{ dependenciesCount }}</span>
      </button>
      <button
        v-if="details.changelog"
        type="button"
        role="tab"
        class="vscode-tab"
        :aria-selected="activeTab === 'changelog'"
        @click="activeTab = 'changelog'"
      >
        Changelog
      </button>
    </nav>

    <div v-if="activeTab === 'details'" role="tabpanel" class="vscode-tab-panel vscode-details-layout">
      <div class="vscode-readme">
        <MarkdownView v-if="details.readme" :text="details.readme" />
        <p v-else class="vscode-empty">No README available for this extension.</p>
      </div>
      <aside class="vscode-meta" aria-label="Extension metadata">
        <h4>More Info</h4>
        <dl class="vscode-meta-grid">
          <dt>Publisher</dt>
          <dd>{{ details.publisher }}</dd>
          <dt>Identifier</dt>
          <dd><code>{{ details.id }}</code></dd>
          <dt>Version</dt>
          <dd>{{ details.version }}</dd>
          <template v-if="details.isBuiltin">
            <dt>Type</dt>
            <dd>Built-in</dd>
          </template>
          <template v-if="details.categories.length">
            <dt>Categories</dt>
            <dd class="vscode-tags">
              <span v-for="category in details.categories" :key="category" class="vscode-tag">{{ category }}</span>
            </dd>
          </template>
          <dt>Source Path</dt>
          <dd><code class="vscode-path">{{ details.path }}</code></dd>
          <template v-if="details.license">
            <dt>License</dt>
            <dd>{{ details.license }}</dd>
          </template>
          <template v-if="details.repository">
            <dt>Repository</dt>
            <dd>
              <a
                v-if="/^https?:\/\//i.test(details.repository)"
                :href="details.repository"
                target="_blank"
                rel="noopener noreferrer"
                class="vscode-link"
              >{{ details.repository }}</a>
              <code v-else>{{ details.repository }}</code>
            </dd>
          </template>
          <template v-if="details.homepage && details.homepage !== details.repository">
            <dt>Homepage</dt>
            <dd>
              <a
                v-if="/^https?:\/\//i.test(details.homepage)"
                :href="details.homepage"
                target="_blank"
                rel="noopener noreferrer"
                class="vscode-link"
              >{{ details.homepage }}</a>
              <code v-else>{{ details.homepage }}</code>
            </dd>
          </template>
        </dl>
      </aside>
    </div>

    <div v-else-if="activeTab === 'contributions'" role="tabpanel" class="vscode-tab-panel">
      <p v-if="contributionsCount === 0" class="vscode-empty">
        This extension does not declare any feature contributions.
      </p>
      <div v-else class="vscode-contributions">
        <section v-if="details.contributions.commands.length" class="vscode-contrib-group">
          <h4>Commands <span class="vscode-count">({{ details.contributions.commands.length }})</span></h4>
          <div class="vscode-table-wrap">
            <table class="vscode-table">
              <thead>
                <tr>
                  <th>Command</th>
                  <th>Title</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="cmd in details.contributions.commands" :key="cmd.command">
                  <td><code>{{ cmd.command }}</code></td>
                  <td>{{ cmd.category ? `${cmd.category}: ${cmd.title}` : cmd.title }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <section v-if="details.contributions.settings.length" class="vscode-contrib-group">
          <h4>Settings <span class="vscode-count">({{ details.contributions.settings.length }})</span></h4>
          <div class="vscode-table-wrap">
            <table class="vscode-table">
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Type</th>
                  <th>Default</th>
                  <th>Description</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="setting in details.contributions.settings" :key="setting.key">
                  <td><code>{{ setting.key }}</code></td>
                  <td><code v-if="setting.type">{{ setting.type }}</code><span v-else class="vscode-muted">—</span></td>
                  <td><code v-if="setting.default !== undefined">{{ setting.default }}</code><span v-else class="vscode-muted">—</span></td>
                  <td>{{ setting.description ?? "" }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <section v-if="details.contributions.views.length" class="vscode-contrib-group">
          <h4>Views <span class="vscode-count">({{ details.contributions.views.length }})</span></h4>
          <div class="vscode-table-wrap">
            <table class="vscode-table">
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Name</th>
                  <th>Container</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="view in details.contributions.views" :key="`${view.container}:${view.id}`">
                  <td><code>{{ view.id }}</code></td>
                  <td>{{ view.name }}</td>
                  <td><code>{{ view.container }}</code></td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <section v-if="details.contributions.languages.length" class="vscode-contrib-group">
          <h4>Languages <span class="vscode-count">({{ details.contributions.languages.length }})</span></h4>
          <div class="vscode-table-wrap">
            <table class="vscode-table">
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Aliases</th>
                  <th>Extensions</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="lang in details.contributions.languages" :key="lang.id">
                  <td><code>{{ lang.id }}</code></td>
                  <td>{{ lang.aliases?.join(", ") || "—" }}</td>
                  <td><code>{{ lang.extensions?.join(", ") || "—" }}</code></td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <section v-if="details.contributions.themes.length" class="vscode-contrib-group">
          <h4>Themes <span class="vscode-count">({{ details.contributions.themes.length }})</span></h4>
          <div class="vscode-table-wrap">
            <table class="vscode-table">
              <thead>
                <tr>
                  <th>Label</th>
                  <th>UI Theme</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="theme in details.contributions.themes" :key="theme.label">
                  <td>{{ theme.label }}</td>
                  <td><code v-if="theme.uiTheme">{{ theme.uiTheme }}</code><span v-else class="vscode-muted">—</span></td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <section v-if="details.contributions.keybindings.length" class="vscode-contrib-group">
          <h4>Keybindings <span class="vscode-count">({{ details.contributions.keybindings.length }})</span></h4>
          <div class="vscode-table-wrap">
            <table class="vscode-table">
              <thead>
                <tr>
                  <th>Command</th>
                  <th>Key</th>
                  <th>When</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="(kb, idx) in details.contributions.keybindings" :key="`${kb.command}:${idx}`">
                  <td><code>{{ kb.command }}</code></td>
                  <td><kbd class="vscode-kbd">{{ formatKeybinding(kb) }}</kbd></td>
                  <td><code v-if="kb.when">{{ kb.when }}</code><span v-else class="vscode-muted">—</span></td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>

    <div v-else-if="activeTab === 'dependencies'" role="tabpanel" class="vscode-tab-panel">
      <div class="vscode-deps-sections">
        <section v-if="dependencyRows.length" class="vscode-deps-group">
          <h4>Extension Dependencies <span class="vscode-count">({{ dependencyRows.length }})</span></h4>
          <ul class="vscode-deps-list">
            <li v-for="row in dependencyRows" :key="row.id">
              <button
                type="button"
                class="vscode-dep-row"
                :disabled="row.status === 'missing'"
                @click="openDependency(row)"
              >
                <span class="vscode-dep-info">
                  <strong>{{ row.displayName }}</strong>
                  <code>{{ row.id }}</code>
                </span>
                <span class="vscode-dep-badge" :data-status="row.status">{{ statusLabel(row.status) }}</span>
              </button>
            </li>
          </ul>
        </section>

        <section v-if="packRows.length" class="vscode-deps-group">
          <h4>Extension Pack <span class="vscode-count">({{ packRows.length }})</span></h4>
          <ul class="vscode-deps-list">
            <li v-for="row in packRows" :key="row.id">
              <button
                type="button"
                class="vscode-dep-row"
                :disabled="row.status === 'missing'"
                @click="openDependency(row)"
              >
                <span class="vscode-dep-info">
                  <strong>{{ row.displayName }}</strong>
                  <code>{{ row.id }}</code>
                </span>
                <span class="vscode-dep-badge" :data-status="row.status">{{ statusLabel(row.status) }}</span>
              </button>
            </li>
          </ul>
        </section>

        <section v-if="dependentRows.length" class="vscode-deps-group">
          <h4>Required By <span class="vscode-count">({{ dependentRows.length }})</span></h4>
          <p class="vscode-deps-note">
            This extension cannot be disabled or uninstalled while dependent extensions require it.
          </p>
          <ul class="vscode-deps-list">
            <li v-for="row in dependentRows" :key="row.id">
              <button type="button" class="vscode-dep-row" @click="openDependency(row)">
                <span class="vscode-dep-info">
                  <strong>{{ row.displayName }}</strong>
                  <code>{{ row.id }}</code>
                </span>
                <span class="vscode-dep-badge" :data-status="row.status">{{ statusLabel(row.status) }}</span>
              </button>
            </li>
          </ul>
        </section>

        <p v-if="!dependencyRows.length && !packRows.length && !dependentRows.length" class="vscode-empty">
          No dependencies or extension pack items declared.
        </p>
      </div>
    </div>

    <div v-else-if="activeTab === 'changelog' && details.changelog" role="tabpanel" class="vscode-tab-panel">
      <div class="vscode-readme">
        <MarkdownView :text="details.changelog" />
      </div>
    </div>
  </section>
</template>

<style scoped>
.vscode-details {
  margin-top: 0;
  container-type: inline-size;
}
.vscode-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 0 20px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 20px;
}
.vscode-tab {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 36px;
  padding: 0;
  border: 0;
  border-bottom: 2px solid transparent;
  margin-bottom: -1px;
  background: transparent;
  color: var(--muted);
  font-size: 13px;
  font-weight: 500;
  text-transform: none;
  cursor: pointer;
}
.vscode-tab:hover {
  color: var(--strong);
}
.vscode-tab[aria-selected="true"] {
  color: var(--strong);
  border-bottom-color: var(--accent);
}
.vscode-tab-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 9px;
  background: color-mix(in srgb, var(--fg) 10%, transparent);
  color: var(--muted);
  font-size: 11px;
  font-weight: 500;
  line-height: 1;
}
.vscode-tab[aria-selected="true"] .vscode-tab-count {
  background: color-mix(in srgb, var(--accent) 18%, transparent);
  color: var(--strong);
}
.vscode-tab-panel {
  min-width: 0;
  user-select: text;
  -webkit-user-select: text;
}
.vscode-details-layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(220px, 280px);
  gap: 24px;
  align-items: start;
}
@container (max-width: 680px) {
  .vscode-details-layout {
    grid-template-columns: minmax(0, 1fr);
  }
}
.vscode-readme {
  min-width: 0;
  overflow-wrap: anywhere;
  font-size: 14px;
  line-height: 1.6;
  color: var(--fg);
}
.vscode-readme :deep(h1) {
  font-size: 1.65em;
  font-weight: 600;
  line-height: 1.3;
  margin: 0 0 14px;
  padding-bottom: 0.3em;
  border-bottom: 1px solid var(--border);
  color: var(--strong);
}
.vscode-readme :deep(h2) {
  font-size: 1.28em;
  font-weight: 600;
  line-height: 1.35;
  margin: 22px 0 10px;
  padding-bottom: 0.25em;
  border-bottom: 1px solid color-mix(in srgb, var(--border) 60%, transparent);
  color: var(--strong);
}
.vscode-readme :deep(h3) {
  font-size: 1.1em;
  font-weight: 600;
  line-height: 1.35;
  margin: 18px 0 8px;
  color: var(--strong);
}
.vscode-readme :deep(h4),
.vscode-readme :deep(h5),
.vscode-readme :deep(h6) {
  font-size: 1em;
  font-weight: 600;
  margin: 16px 0 6px;
  color: var(--strong);
}
.vscode-readme :deep(p) {
  margin: 0 0 12px;
}
.vscode-readme :deep(ul),
.vscode-readme :deep(ol) {
  margin: 0 0 12px;
  padding-left: 1.5em;
}
.vscode-readme :deep(li) {
  margin: 4px 0;
}
.vscode-readme :deep(img) {
  max-width: 100%;
  height: auto;
  vertical-align: middle;
}
.vscode-readme :deep(:not(pre) > code) {
  padding: 0.15em 0.35em;
  border-radius: 3px;
  font-size: 0.88em;
  background: color-mix(in srgb, var(--fg) 7%, transparent);
}
.vscode-readme :deep(blockquote) {
  margin: 0 0 12px;
  padding: 4px 12px;
  border-left: 3px solid var(--border);
  color: var(--muted);
}
.vscode-readme :deep(hr) {
  border: 0;
  border-top: 1px solid var(--border);
  margin: 18px 0;
}
.vscode-readme :deep(pre) {
  margin: 0 0 14px;
}
.vscode-meta {
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: color-mix(in srgb, var(--fg) 2%, var(--bg));
}
.vscode-meta h4,
.vscode-contrib-group h4,
.vscode-deps-group h4 {
  margin: 0 0 10px;
  color: var(--strong);
  font-size: 12px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.03em;
}
.vscode-count {
  color: var(--muted);
  font-weight: 400;
}
.vscode-meta-grid {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  gap: 6px 12px;
  margin: 0;
  font-size: 12px;
}
.vscode-meta-grid dt {
  color: var(--muted);
}
.vscode-meta-grid dd {
  margin: 0;
  color: var(--fg);
  overflow-wrap: anywhere;
  user-select: text;
  -webkit-user-select: text;
}
.vscode-path {
  font-size: 11px;
  word-break: break-all;
}
.vscode-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.vscode-tag {
  padding: 1px 6px;
  border: 1px solid var(--border);
  border-radius: 3px;
  font-size: 11px;
  color: var(--fg);
}
.vscode-link {
  color: var(--accent);
  text-decoration: none;
}
.vscode-link:hover {
  text-decoration: underline;
}
.vscode-empty {
  margin: 0;
  color: var(--muted);
  font-size: 13px;
}
.vscode-muted {
  color: var(--muted);
}
.vscode-contributions,
.vscode-deps-sections {
  display: flex;
  flex-direction: column;
  gap: 20px;
}
.vscode-contrib-group {
  min-width: 0;
}
.vscode-table-wrap {
  overflow-x: auto;
  max-width: 100%;
}
.vscode-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}
.vscode-table th,
.vscode-table td {
  padding: 6px 10px;
  border-bottom: 1px solid var(--border);
  text-align: left;
  vertical-align: top;
  overflow-wrap: anywhere;
}
.vscode-table th {
  color: var(--muted);
  font-weight: 600;
  white-space: nowrap;
}
.vscode-kbd {
  display: inline-block;
  padding: 1px 5px;
  border: 1px solid var(--border);
  border-radius: 3px;
  background: color-mix(in srgb, var(--fg) 6%, var(--bg));
  font-family: var(--font-mono, monospace);
  font-size: 11px;
}
.vscode-deps-note {
  margin: 0 0 8px;
  color: var(--muted);
  font-size: 12px;
}
.vscode-deps-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.vscode-dep-row {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: transparent;
  color: var(--fg);
  text-align: left;
  cursor: pointer;
}
.vscode-dep-row:hover:not(:disabled) {
  background: var(--hover);
}
.vscode-dep-row:disabled {
  opacity: 0.7;
  cursor: default;
}
.vscode-dep-info {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.vscode-dep-info strong {
  color: var(--strong);
  font-size: 13px;
  font-weight: 600;
}
.vscode-dep-info code {
  color: var(--muted);
  font-size: 11px;
}
.vscode-dep-badge {
  flex: none;
  padding: 2px 7px;
  border-radius: 10px;
  font-size: 11px;
  font-weight: 500;
  border: 1px solid var(--border);
}
.vscode-dep-badge[data-status="installed"] {
  border-color: color-mix(in srgb, var(--accent) 45%, transparent);
  background: color-mix(in srgb, var(--accent) 14%, transparent);
  color: var(--strong);
}
.vscode-dep-badge[data-status="disabled"] {
  border-color: color-mix(in srgb, var(--modified) 45%, transparent);
  background: color-mix(in srgb, var(--modified) 14%, transparent);
  color: var(--modified);
}
.vscode-dep-badge[data-status="available"] {
  background: color-mix(in srgb, var(--fg) 8%, transparent);
  color: var(--fg);
}
.vscode-dep-badge[data-status="missing"] {
  border-color: color-mix(in srgb, var(--red) 45%, transparent);
  background: color-mix(in srgb, var(--red) 12%, transparent);
  color: var(--red);
}
</style>
