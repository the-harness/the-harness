<script setup lang="ts">
import { ExtensionRow, UiExtensionClient, UiExtensionsService } from "@harness/extensions/ui";
import { computed, onMounted, ref, watch } from "vue";
import { Button, Notice, Pane } from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { MenuAction } from "@harness/ui-menu";
import { UiTabsService } from "@harness/ui-tabs";
import { catalogRefreshTick } from "./catalog-refresh.ts";
import { VscodeCatalogDetailsTab } from "./catalog-tab.ts";
import {
  fromHarnessVscodeExtensionId,
  toHarnessVscodeExtensionId,
  VscodeExtensionsRpc,
  VscodeExtensionsStateSync,
  type VscodeCatalogEntry,
} from "../types.ts";

const props = defineProps<{ readonly query: string }>();

const extensions = useService(UiExtensionsService);
const tabs = useService(UiTabsService);
const extensionClient = useService(UiExtensionClient);
const rpc = extensionClient.rpc.use(VscodeExtensionsRpc);
const { config } = extensionClient.stateSync.use(VscodeExtensionsStateSync);

const entries = ref<readonly VscodeCatalogEntry[]>([]);
const loading = ref(false);
const error = ref("");
const installingIds = ref<ReadonlySet<string>>(new Set());
let loadSequence = 0;

const installedIds = computed(() => {
  const set = new Set<string>();
  for (const item of extensions.extensions.value ?? []) {
    const vscodeId = fromHarnessVscodeExtensionId(item.id);
    if (vscodeId) set.add(vscodeId.toLowerCase());
  }
  return set;
});

function isInstalling(id: string): boolean {
  return installingIds.value.has(id.toLowerCase()) || extensions.isInstalling(id);
}

function isCatalogOpen(extensionId: string): boolean {
  const key = extensionId.toLowerCase();
  return tabs.groups.value.some(({ activeTabId }) => {
    const descriptor = activeTabId ? tabs.get(activeTabId)?.descriptor : undefined;
    return descriptor instanceof VscodeCatalogDetailsTab && descriptor.extensionId.toLowerCase() === key;
  });
}

function openCatalogEntry(entry: VscodeCatalogEntry): void {
  tabs.open(VscodeCatalogDetailsTab.create({ extensionId: entry.id, displayName: entry.displayName }));
}

async function installEntry(entry: VscodeCatalogEntry): Promise<void> {
  if (!extensions.extensions.value || isInstalling(entry.id)) return;
  const key = entry.id.toLowerCase();
  const next = new Set(installingIds.value);
  next.add(key);
  installingIds.value = next;
  try {
    await extensions.perform(async () => {
      await rpc.install({ id: entry.id });
      const harnessId = toHarnessVscodeExtensionId(entry.id);
      const installed = extensions.extensions.value?.find((item) => item.id === harnessId);
      if (installed) extensions.open(installed);
    });
  } finally {
    const after = new Set(installingIds.value);
    after.delete(key);
    installingIds.value = after;
  }
}

function parseQuery(raw: string) {
  let installedOnly = false;
  let builtinOnly = false;
  const freeTokens: string[] = [];
  for (const token of raw.trim().split(/\s+/).filter(Boolean)) {
    const lower = token.toLowerCase();
    if (lower === "@installed" || lower === "@enabled" || lower === "@disabled") {
      installedOnly = true;
    } else if (lower === "@builtin") {
      builtinOnly = true;
    } else {
      freeTokens.push(lower);
    }
  }
  return { installedOnly, builtinOnly, text: freeTokens.join(" ") };
}

function matchRank(entry: VscodeCatalogEntry, text: string): number {
  const name = entry.displayName.toLowerCase();
  const id = entry.id.toLowerCase();
  if (name === text || id === text) return 0;
  if (name.startsWith(text) || id.startsWith(text)) return 1;
  if (name.includes(text) || id.includes(text)) return 2;
  const haystack = `${entry.publisher} ${entry.description ?? ""} ${entry.categories.join(" ")}`.toLowerCase();
  return haystack.includes(text) ? 3 : -1;
}

function sourceLabel(entry: VscodeCatalogEntry): string {
  return entry.isBuiltin ? `${entry.publisher} · Built-in` : entry.publisher;
}

const rows = computed(() => {
  const { installedOnly, builtinOnly, text } = parseQuery(props.query);
  if (installedOnly) return [];

  const candidates = entries.value.filter((entry) => {
    if (installedIds.value.has(entry.id.toLowerCase())) return false;
    if (builtinOnly && !entry.isBuiltin) return false;
    return true;
  });

  const ranked = text
    ? candidates
        .map((entry) => ({ entry, rank: matchRank(entry, text) }))
        .filter((item) => item.rank >= 0)
        .sort((a, b) =>
          a.rank - b.rank ||
          a.entry.displayName.localeCompare(b.entry.displayName, undefined, { sensitivity: "base" }),
        )
        .map((item) => item.entry)
    : [...candidates].sort((a, b) =>
        a.displayName.localeCompare(b.displayName, undefined, { sensitivity: "base" }),
      );

  return ranked.map((entry) => ({
    entry,
    installAction: [
      MenuAction.create({
        id: `install:${entry.id}`,
        label: isInstalling(entry.id) ? "Installing…" : "Install",
        disabled: !extensions.extensions.value || isInstalling(entry.id),
        run: () => installEntry(entry),
      }),
    ],
  }));
});

async function loadCatalog(): Promise<void> {
  const sequence = ++loadSequence;
  loading.value = true;
  error.value = "";
  try {
    const result = await rpc.listCatalog();
    if (sequence === loadSequence) entries.value = result;
  } catch (err) {
    if (sequence === loadSequence) error.value = err instanceof Error ? err.message : String(err);
  } finally {
    if (sequence === loadSequence) loading.value = false;
  }
}

onMounted(() => {
  void loadCatalog();
});

watch(
  () => config.value?.directories.join("\0"),
  (nextKey, prevKey) => {
    if (nextKey !== undefined && prevKey !== undefined && nextKey !== prevKey) {
      void loadCatalog();
    }
  },
);

watch(catalogRefreshTick, () => {
  void loadCatalog();
});
</script>

<template>
  <Pane title="Local VS Code" :count="rows.length" :open="Boolean(query.trim())">
    <div v-if="error" class="vscode-section-state">
      <Notice severity="error">{{ error }}</Notice>
      <Button @click="loadCatalog">Retry</Button>
    </div>
    <div v-else-if="loading && !entries.length" class="vscode-section-empty" role="status">
      Scanning local VS Code extensions…
    </div>
    <div v-else-if="!rows.length" class="vscode-section-empty" role="status">
      {{ query ? "No matching VS Code extensions." : "No uninstalled local VS Code extensions found." }}
    </div>
    <ul v-else class="vscode-extension-list">
      <ExtensionRow
        v-for="row in rows"
        :key="row.entry.id"
        :name="row.entry.displayName"
        :version="row.entry.version"
        :description="row.entry.description ?? row.entry.id"
        :source-label="sourceLabel(row.entry)"
        icon-class="i-codicon-extensions"
        :image-url="row.entry.iconUrl"
        :selected="isCatalogOpen(row.entry.id)"
        :primary="row.installAction"
        @select="openCatalogEntry(row.entry)"
      />
    </ul>
  </Pane>
</template>

<style scoped>
.vscode-extension-list {
  margin: 0;
  padding: 0;
  list-style: none;
}
.vscode-section-empty {
  padding: 8px 20px;
  color: var(--subtle);
  font-size: 12px;
}
.vscode-section-state {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  padding: 8px 16px;
}
</style>
