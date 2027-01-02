<!-- UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; components: Pane, InputBox, List, Toolbar, ActionMenu. Adaptation: Global settings ACP agent list modeled after ExtensionsPanel and ExtensionRow (Enabled / Available panes, Enable / Install buttons, and Gear ActionMenu). -->
<script setup lang="ts">
import { computed, nextTick, reactive, ref, shallowRef, useTemplateRef, watch } from "vue";
import type { AgentPresetId } from "@harness/agent-preset/types";
import {
  AcpAgentsContract,
  AcpAgentsStateSyncContract,
  type AcpAgentSummary,
  type AcpCatalogEntry,
  type AcpQuota,
  type SaveAcpAgent,
} from "../contract.ts";
import { RpcClientService } from "@harness/rpc";
import { StateSyncClientService } from "@harness/state-sync";
import {
  ActionMenu,
  Button,
  IconButton,
  Menu,
  MenuAction,
  Notice,
  Pane,
  PresetIcon,
  type ResolvedMenuGroup,
} from "@harness/ui-components-base";
import { useService } from "@harness/ui-di";
import { UiNotificationService } from "@harness/ui-notifications";
import AcpAgentEditor from "./AcpAgentEditor.vue";

type Page =
  | { readonly kind: "list" }
  | { readonly kind: "create" }
  | { readonly kind: "edit"; readonly agent: AcpAgentSummary };

const acpRpc = useService(RpcClientService).use(AcpAgentsContract);
const revision = useService(StateSyncClientService).use(AcpAgentsStateSyncContract).revision;
const notifications = useService(UiNotificationService);

const agents = shallowRef<readonly AcpAgentSummary[]>([]);
const catalog = shallowRef<readonly AcpCatalogEntry[]>([]);
const page = shallowRef<Page>({ kind: "list" });
const heading = useTemplateRef("heading");
const searchInput = useTemplateRef("searchInput");
const search = ref("");
const loading = ref(false);
const saving = ref(false);
const pendingIds = reactive(new Set<AgentPresetId>());
const quotaById = reactive(new Map<AgentPresetId, AcpQuota>());
const quotaLoadingIds = reactive(new Set<AgentPresetId>());
const error = ref("");
const editorError = ref("");
let loadSequence = 0;

const configuredById = computed(() => new Map(agents.value.map((agent) => [agent.id, agent])));
const catalogById = computed(() => new Map(catalog.value.map((entry) => [entry.id, entry])));

function matchesQuery(parts: readonly (string | undefined)[]): boolean {
  const query = search.value.trim().toLowerCase();
  if (!query) return true;
  return parts.some((part) => part?.toLowerCase().includes(query));
}

const enabledAgents = computed(() =>
  agents.value.filter((agent) =>
    matchesQuery([agent.name, agent.id, agent.command, agent.description]),
  ),
);

const availableCatalog = computed(() =>
  catalog.value
    .filter(
      (entry) =>
        !configuredById.value.has(entry.id) &&
        matchesQuery([entry.name, entry.id, entry.command, entry.description]),
    )
    .sort((a, b) => Number(b.available) - Number(a.available)),
);

function sameRecord(
  a: Readonly<Record<string, string>> | undefined,
  b: Readonly<Record<string, string>> | undefined,
): boolean {
  const keysA = Object.keys(a ?? {});
  const keysB = Object.keys(b ?? {});
  if (keysA.length !== keysB.length) return false;
  return keysA.every((key) => a?.[key] === b?.[key]);
}

function isCustomized(
  entry: AcpCatalogEntry | undefined,
  configured: AcpAgentSummary | undefined,
): boolean {
  if (!entry || !configured) return false;
  return (
    configured.name !== entry.name ||
    (configured.description ?? "") !== entry.description ||
    configured.command !== entry.command ||
    configured.args.length !== entry.args.length ||
    configured.args.some((arg, index) => arg !== entry.args[index]) ||
    !sameRecord(configured.env, entry.env) ||
    configured.permissionMode !== entry.permissionMode
  );
}

function formatPermissionMode(mode: AcpAgentSummary["permissionMode"]): string {
  return mode === "auto" ? "Auto-approve" : "Ask";
}

function enabledMenuGroups(agent: AcpAgentSummary): readonly ResolvedMenuGroup[] {
  const entry = catalogById.value.get(agent.id);
  const customized = isCustomized(entry, agent);
  return new Menu({
    primary: () => [
      MenuAction.create({
        id: "configure",
        label: "Configure",
        run: () => navigate({ kind: "edit", agent }),
      }),
      MenuAction.create({
        id: "reset",
        label: "Reset Setting",
        visible: customized && Boolean(entry),
        disabled: pendingIds.has(agent.id),
        run: () => entry && void handleReset(entry, agent),
      }),
    ],
    danger: () => [
      entry
        ? MenuAction.create({
            id: "disable",
            label: "Disable",
            disabled: pendingIds.has(agent.id),
            run: () => void handleToggleCatalog(entry, false),
          })
        : MenuAction.create({
            id: "remove",
            label: "Remove",
            disabled: pendingIds.has(agent.id),
            run: () => void handleRemove(agent, false),
          }),
    ],
  }).resolve(undefined);
}

function availableMenuGroups(entry: AcpCatalogEntry): readonly ResolvedMenuGroup[] {
  return new Menu({
    actions: () => [
      MenuAction.create({
        id: "enable",
        label: "Enable Anyway",
        disabled: pendingIds.has(entry.id),
        run: () => void handleToggleCatalog(entry, true),
      }),
      MenuAction.create({
        id: "install",
        label: "Open Installation Guide",
        run: () => openInstallGuide(entry.installUrl),
      }),
    ],
  }).resolve(undefined);
}

function openInstallGuide(url: string) {
  window.open(url, "_blank", "noopener,noreferrer");
}

function clearSearch() {
  search.value = "";
  searchInput.value?.focus();
}

async function load() {
  const sequence = ++loadSequence;
  loading.value = true;
  error.value = "";
  try {
    const [listResult, catalogResult] = await Promise.all([acpRpc.list(), acpRpc.catalog()]);
    if (sequence !== loadSequence) return;
    agents.value = listResult;
    catalog.value = catalogResult;
  } catch (cause) {
    if (sequence === loadSequence) error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    if (sequence === loadSequence) loading.value = false;
  }
}

function navigate(next: Page) {
  editorError.value = "";
  page.value = next;
  void nextTick(() => heading.value?.focus());
  if (next.kind === "list") void load();
}

async function handleSave(payload: SaveAcpAgent) {
  saving.value = true;
  editorError.value = "";
  try {
    await acpRpc.save(payload);
    notifications.success(`${payload.name} saved`);
    navigate({ kind: "list" });
  } catch (cause) {
    editorError.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    saving.value = false;
  }
}

async function handleToggleCatalog(entry: AcpCatalogEntry, enabled: boolean) {
  if (pendingIds.has(entry.id)) return;
  pendingIds.add(entry.id);
  error.value = "";
  try {
    if (enabled) {
      await acpRpc.save({
        id: entry.id,
        name: entry.name,
        description: entry.description,
        command: entry.command,
        args: [...entry.args],
        env: entry.env ? { ...entry.env } : undefined,
        permissionMode: entry.permissionMode,
      });
      notifications.success(`${entry.name} enabled`);
    } else {
      const configured = configuredById.value.get(entry.id);
      if (configured) {
        await acpRpc.remove({ id: configured.id, revision: configured.revision });
        notifications.success(`${entry.name} disabled`);
      }
    }
    await load();
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    pendingIds.delete(entry.id);
  }
}

async function handleReset(entry: AcpCatalogEntry, configured: AcpAgentSummary, returnToList = false) {
  if (pendingIds.has(entry.id)) return;
  pendingIds.add(entry.id);
  error.value = "";
  try {
    await acpRpc.reset({ id: configured.id, revision: configured.revision });
    notifications.success(`${entry.name} reset to default`);
    if (returnToList) navigate({ kind: "list" });
    else await load();
  } catch (cause) {
    if (returnToList) editorError.value = cause instanceof Error ? cause.message : String(cause);
    else error.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    pendingIds.delete(entry.id);
  }
}

async function handleRemove(agent: AcpAgentSummary, returnToList = true) {
  if (pendingIds.has(agent.id)) return;
  pendingIds.add(agent.id);
  try {
    await acpRpc.remove({ id: agent.id, revision: agent.revision });
    notifications.success(`${agent.name} removed`);
    if (returnToList) navigate({ kind: "list" });
    else await load();
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    if (returnToList) editorError.value = message;
    else error.value = message;
  } finally {
    pendingIds.delete(agent.id);
  }
}

async function handleCheckQuota(id: AgentPresetId) {
  if (quotaLoadingIds.has(id)) return;
  quotaLoadingIds.add(id);
  editorError.value = "";
  try {
    quotaById.set(id, await acpRpc.quota({ id }));
  } catch (cause) {
    if (page.value.kind === "edit" && page.value.agent.id === id) {
      editorError.value = cause instanceof Error ? cause.message : String(cause);
    }
  } finally {
    quotaLoadingIds.delete(id);
  }
}

watch(
  () => revision.value,
  () => void load(),
  { immediate: true },
);
</script>

<template>
  <section class="acp-agents" aria-label="ACP agents">
    <header class="acp-page-heading">
      <IconButton
        v-if="page.kind !== 'list'"
        icon="i-codicon-arrow-left"
        label="Back to ACP agents"
        :disabled="saving || (page.kind === 'edit' && pendingIds.has(page.agent.id))"
        @click="navigate({ kind: 'list' })"
      />
      <div class="acp-heading-copy">
        <h3 ref="heading" tabindex="-1">
          {{
            page.kind === "create"
              ? "Add ACP Agent"
              : page.kind === "edit"
                ? page.agent.name
                : "ACP Agents"
          }}
        </h3>
        <p v-if="page.kind === 'list'" class="acp-subtitle">
          Connect external Agent Client Protocol (ACP) coding agents as chat presets.
        </p>
      </div>
      <Button
        v-if="page.kind === 'list'"
        variant="primary"
        @click="navigate({ kind: 'create' })"
      >
        <span class="i-codicon-add" aria-hidden="true" />
        Add Agent
      </Button>
    </header>

    <Notice v-if="error && page.kind === 'list'" severity="error" variant="banner" class="acp-error">
      {{ error }}
      <template #actions><Button :disabled="loading" @click="load">Retry</Button></template>
    </Notice>

    <AcpAgentEditor
      v-if="page.kind === 'create' || page.kind === 'edit'"
      :key="page.kind === 'edit' ? page.agent.revision : 'create'"
      :agent="page.kind === 'edit' ? page.agent : undefined"
      :saving="saving || (page.kind === 'edit' && pendingIds.has(page.agent.id))"
      :can-reset="
        page.kind === 'edit' &&
        isCustomized(catalogById.get(page.agent.id), page.agent)
      "
      :quota="page.kind === 'edit' ? quotaById.get(page.agent.id) : undefined"
      :quota-loading="page.kind === 'edit' ? quotaLoadingIds.has(page.agent.id) : false"
      :error="editorError"
      @save="handleSave"
      @reset="
        page.kind === 'edit' &&
        catalogById.get(page.agent.id) &&
        handleReset(catalogById.get(page.agent.id)!, page.agent, true)
      "
      @remove="page.kind === 'edit' && handleRemove(page.agent)"
      @check-quota="page.kind === 'edit' && handleCheckQuota(page.agent.id)"
      @cancel="navigate({ kind: 'list' })"
    />

    <template v-else>
      <div class="acp-search-bar">
        <div class="acp-search-field">
          <input
            ref="searchInput"
            v-model="search"
            type="search"
            aria-label="Search ACP agents"
            placeholder="Search ACP agents"
          />
          <IconButton
            icon="i-codicon-clear-all"
            label="Clear ACP Agents Search"
            :disabled="!search"
            @click="clearSearch"
          />
        </div>
      </div>

      <p v-if="loading && catalog.length === 0" role="status" class="acp-empty">Loading…</p>

      <div v-else class="acp-sections">
        <Pane title="Enabled" :count="enabledAgents.length" open>
          <p v-if="enabledAgents.length === 0" class="acp-empty" role="status">
            {{ search ? "No matching enabled agents." : "No ACP agents enabled." }}
          </p>
          <ul v-else class="acp-list">
            <li
              v-for="agent in enabledAgents"
              :key="agent.id"
              class="extension-row"
              :class="{
                'acp-row-modified': isCustomized(catalogById.get(agent.id), agent),
              }"
            >
              <button
                type="button"
                class="extension-row-target"
                :aria-label="`Configure ${agent.name}`"
                @click="navigate({ kind: 'edit', agent })"
              >
                <span class="extension-row-icon" aria-hidden="true">
                  <PresetIcon
                    v-if="catalogById.get(agent.id)?.icon"
                    :icon="catalogById.get(agent.id)!.icon"
                  />
                  <span v-else class="i-codicon-terminal" />
                </span>
                <span class="extension-row-copy">
                  <strong class="extension-row-name">{{ agent.name }}</strong>
                  <span class="extension-row-description">
                    {{ agent.description || [agent.command, ...agent.args].join(" ") }}
                  </span>
                </span>
              </button>
              <div class="extension-row-footer">
                <span class="extension-row-source">
                  <code>{{ [agent.command, ...agent.args].join(" ") }}</code>
                  · {{ formatPermissionMode(agent.permissionMode) }}
                  <template v-if="isCustomized(catalogById.get(agent.id), agent)">
                    · <span class="acp-modified-tag">Modified</span>
                  </template>
                </span>
                <div class="extension-row-actions">
                  <ActionMenu
                    :label="`Manage ${agent.name}`"
                    :groups="enabledMenuGroups(agent)"
                    align="end"
                  >
                    <span class="i-codicon-gear" aria-hidden="true" />
                  </ActionMenu>
                </div>
              </div>
            </li>
          </ul>
        </Pane>

        <Pane title="Available" :count="availableCatalog.length" open>
          <p v-if="availableCatalog.length === 0" class="acp-empty" role="status">
            {{ search ? "No matching available agents." : "All built-in ACP agents are enabled." }}
          </p>
          <ul v-else class="acp-list">
            <li v-for="entry in availableCatalog" :key="entry.id" class="extension-row">
              <button
                type="button"
                class="extension-row-target"
                :aria-label="entry.available ? `Enable ${entry.name}` : `Open installation guide for ${entry.name}`"
                @click="entry.available ? handleToggleCatalog(entry, true) : openInstallGuide(entry.installUrl)"
              >
                <span class="extension-row-icon" aria-hidden="true">
                  <PresetIcon v-if="entry.icon" :icon="entry.icon" />
                  <span v-else class="i-codicon-terminal" />
                </span>
                <span class="extension-row-copy">
                  <strong class="extension-row-name">{{ entry.name }}</strong>
                  <span class="extension-row-description">{{ entry.description }}</span>
                </span>
              </button>
              <div class="extension-row-footer">
                <span class="extension-row-source">
                  <code>{{ [entry.command, ...entry.args].join(" ") }}</code>
                  · {{ entry.available ? "Installed" : "Not installed" }}
                </span>
                <div class="extension-row-actions">
                  <Button
                    v-if="entry.available"
                    variant="primary"
                    :disabled="pendingIds.has(entry.id)"
                    @click="handleToggleCatalog(entry, true)"
                  >
                    Enable
                  </Button>
                  <template v-else>
                    <IconButton
                      icon="i-codicon-link-external"
                      label="Open installation guide"
                      @click="openInstallGuide(entry.installUrl)"
                    />
                    <ActionMenu
                      :label="`More actions for ${entry.name}`"
                      :groups="availableMenuGroups(entry)"
                      align="end"
                    >
                      <span class="i-codicon-gear" aria-hidden="true" />
                    </ActionMenu>
                  </template>
                </div>
              </div>
            </li>
          </ul>
        </Pane>
      </div>
    </template>
  </section>
</template>

<style scoped>
.acp-agents {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-height: 0;
  color: var(--fg);
  padding: 4px 12px 10px;
}

.acp-page-heading {
  display: flex;
  flex: none;
  align-items: flex-start;
  gap: 8px;
  margin-bottom: 10px;
}

.acp-heading-copy {
  flex: 1;
  min-width: 0;
}

.acp-heading-copy h3 {
  margin: 0;
  color: var(--strong);
  font-size: 17px;
  font-weight: 600;
  line-height: 24px;
  overflow-wrap: anywhere;
}

.acp-heading-copy h3:focus {
  outline: none;
}

.acp-subtitle {
  margin: 2px 0 0;
  font-size: 12px;
  color: var(--muted);
}

.acp-page-heading > .primary-button {
  display: inline-flex;
  gap: 6px;
  align-items: center;
  white-space: nowrap;
}

.acp-error {
  margin-bottom: 12px;
}

.acp-search-bar {
  flex-shrink: 0;
  padding: 2px 0 8px;
}

.acp-search-field {
  display: flex;
  align-items: center;
  gap: 2px;
  height: 26px;
  padding: 2px 2px 2px 6px;
  border: 1px solid var(--vscode-input-border, var(--control-border));
  border-radius: 4px;
  background: var(--vscode-input-background, var(--input));
  color: var(--vscode-input-foreground, var(--fg));
}

.acp-search-field:focus-within {
  outline: 1px solid var(--vscode-focusBorder, var(--focus));
  outline-offset: -1px;
}

.acp-search-field input {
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

.acp-search-field input::placeholder {
  color: var(--vscode-input-placeholderForeground, var(--subtle));
}

.acp-search-field input:focus-visible {
  outline: none;
}

.acp-search-field input::-webkit-search-cancel-button {
  appearance: none;
}

.acp-sections {
  border: 1px solid var(--border);
  border-radius: 4px;
  overflow: hidden;
}

.acp-sections :deep(.pane-heading) {
  padding-inline: 10px 12px;
}

.acp-sections :deep(.count-badge) {
  height: 16px;
  min-width: 16px;
  background: color-mix(in srgb, var(--surface), var(--fg) 17%);
  color: var(--strong);
}

.acp-list {
  margin: 0;
  padding: 0;
  list-style: none;
}

.extension-row {
  display: grid;
  grid-template-columns: 42px minmax(0, 1fr);
  grid-template-rows: 33px 20px;
  gap: 1px 9px;
  padding: 6px 10px 5px 14px;
  --extension-icon-color: var(--accent);
}

.extension-row:hover,
.extension-row:focus-within {
  background: var(--hover);
}

.acp-row-modified {
  box-shadow: inset 2px 0 0 var(--vscode-settings-modifiedItemIndicator, var(--accent));
}

.extension-row-target {
  grid-area: 1 / 1 / 3 / 3;
  display: grid;
  grid-template-columns: 42px minmax(0, 1fr);
  align-content: start;
  gap: 9px;
  min-width: 0;
  padding: 0;
  text-align: start;
  border-radius: 0;
  cursor: pointer;
}

.extension-row-icon {
  display: grid;
  place-items: center;
  width: 40px;
  height: 40px;
  margin-top: 5px;
  border-radius: 8px;
  font-size: 20px;
  color: var(--extension-icon-color);
  background: color-mix(in srgb, var(--extension-icon-color) 13%, transparent);
  overflow: hidden;
}

.extension-row-copy {
  display: block;
  min-width: 0;
}

.extension-row-name,
.extension-row-description,
.extension-row-source {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.extension-row-name {
  color: var(--strong);
  font-size: 13px;
  line-height: 18px;
  font-weight: 600;
}

.extension-row-description {
  color: var(--muted);
  font-size: 12px;
  line-height: 15px;
}

.extension-row-footer {
  position: relative;
  grid-area: 2 / 2;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
  pointer-events: none;
}

.extension-row-source {
  color: var(--muted);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}

.acp-modified-tag {
  color: var(--vscode-settings-modifiedItemIndicator, var(--accent));
}

.extension-row-actions {
  display: flex;
  align-items: center;
  flex-shrink: 0;
  gap: 3px;
  pointer-events: auto;
}

.extension-row-actions :deep(:is(.menu-trigger, .icon-button)) {
  width: 22px;
  height: 20px;
  min-width: 0;
  min-height: 0;
  padding: 0;
  font-size: 14px;
}

.extension-row-actions :deep(:is(.primary-button, .secondary-button)) {
  padding: 1px 6px;
  line-height: 14px;
  font-size: 11px;
}

.acp-empty {
  padding: 10px 14px;
  margin: 0;
  color: var(--muted);
  font-size: 12px;
}
</style>
