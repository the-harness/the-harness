<!--
  UI reference skill: vscode-ui
  Reference revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e
  Reference components: SettingsEditor, SettingsRow, InputBox, SelectBox, ActionBar, Button
  Adaptation: Workspace configuration editor adapting VS Code SettingsEditor row geometry, focus navigation, and setting-list-widget inline add/edit/remove behavior for multi-folder workspaces and instructions.
-->
<!-- Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT License. -->
<script setup lang="ts">
import { computed, effectScope, nextTick, onScopeDispose, ref, useId, watch } from "vue";
import { brand } from "@harness/brand";
import { UiGatewayService } from "@harness/gateway/ui";
import { StateSyncClientService, type StateSyncClient } from "@harness/state-sync";
import { AgentPresetStateSyncContract } from "@harness/agent-preset/contract";
import type { ChatPreset } from "@harness/agent-preset/types";
import { Button, ContextMenu, IconButton, Notice } from "@harness/ui-components-base";
import { useOptionalService, useService, useScope } from "@harness/ui-di";
import { UiFilePickerService } from "@harness/ui-file-picker";
import { UiWorkbenchService } from "@harness/ui-workbench";
import { UiWorkspaceService, type WorkspaceFolderMenuContext } from "@harness/ui-workspace";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import WorkspaceAgentSelect from "./WorkspaceAgentSelect.vue";

const workspaceService = useService(UiWorkspaceService);
const workbench = useOptionalService(UiWorkbenchService);
const pickerScope = useScope();
const gateway = useOptionalService(UiGatewayService);
const localStateSync = useService(StateSyncClientService);
const presetScope = effectScope();
onScopeDispose(() => presetScope.stop());
const presetClients = new WeakMap<
  StateSyncClientService,
  StateSyncClient<typeof AgentPresetStateSyncContract>
>();

const workspaceId = computed(() =>
  workbench?.primaryTarget.value?.kind === "workspace" && workbench.primaryTarget.value.id
    ? brand<WorkspaceId>(workbench.primaryTarget.value.id)
    : workspaceService.activeWorkspaceId.value,
);

const workspace = computed(
  () => workspaceService.getWorkspace(workspaceId.value) ??
    (workbench?.primaryTarget.value?.kind === "workspace" ? undefined : workspaceService.currentWorkspace.value),
);

const workspaceStateSync = computed(() => {
  const remote = workspace.value && workspaceService.getRemoteInfo(workspace.value.id);
  return remote ? gateway?.scope(remote.harnessId).get(StateSyncClientService) : localStateSync;
});

const presetClient = computed(() => {
  const stateSync = workspaceStateSync.value;
  if (!stateSync) return undefined;
  let client = presetClients.get(stateSync);
  if (!client) {
    client = presetScope.run(() => stateSync.use(AgentPresetStateSyncContract))!;
    presetClients.set(stateSync, client);
  }
  return client;
});

const presets = computed<readonly ChatPreset[]>(() => presetClient.value?.presets.value ?? []);
const loadingPresets = computed(() => Boolean(presetClient.value) && !presetClient.value!.presets.synced);
const presetError = computed(() => (workspaceStateSync.value ? "" : "Remote workspace is not connected."));

const defaultPreset = computed({
  get: () => workspace.value?.defaultPresetId ?? "",
  set: (id: string) => {
    if (workspace.value) workspaceService.updateDefaultPreset(workspace.value.id, id || undefined);
  },
});

const folderRows = computed(() => {
  const ws = workspace.value;
  if (!ws) return [];
  const pathCounts = new Map<string, number>();
  for (const folder of ws.folders) {
    pathCounts.set(folder, (pathCounts.get(folder) ?? 0) + 1);
  }
  const occurrences = new Map<string, number>();
  return ws.folders.map((folder) => {
    const occurrence = occurrences.get(folder) ?? 0;
    occurrences.set(folder, occurrence + 1);
    // When a duplicate disappears, its former occurrence may now refer to a different row.
    return { folder, key: JSON.stringify([ws.id, folder, pathCounts.get(folder), occurrence]) };
  });
});

const editorRoot = ref<HTMLElement>();
const nameRow = ref<HTMLElement>();
const foldersRow = ref<HTMLElement>();
const instructionsRow = ref<HTMLElement>();
const agentRow = ref<HTMLElement>();

const focusedKey = ref<string>("");
const hoveredKey = ref<string>("");

const nameDraft = ref("");
const nameError = ref("");
const nameErrorId = useId();

const selectedFolderKey = ref<string | null>(null);
const editingFolderKey = ref<string | null>(null);
const folderDraft = ref("");
const folderError = ref("");
const folderErrorId = useId();
const folderEditInput = ref<HTMLInputElement>();
const addButtonWrap = ref<HTMLElement>();
const folderMenu = ref<InstanceType<typeof ContextMenu>>();
const folderMenuTarget = shallowRef<{ context: Pick<WorkspaceFolderMenuContext, "workspaceId" | "folder">; key?: string }>();
const folderMenuGroups = computed(() => {
  const target = folderMenuTarget.value;
  if (!target || target.context.workspaceId !== workspace.value?.id) return [];
  const index = folderRows.value.findIndex(({ key }) => key === target.key);
  if (target.key !== undefined && index < 0) return [];
  return workspaceService.folderMenu.resolve({
    ...target.context,
    canRemove: !!workspace.value?.folders.some((folder) => folder !== target.context.folder),
    edit: () => startEditFolder(index),
    remove: () => removeFolder(target.context.folder!, index),
    add: addFolder,
  });
});

async function openFolderMenu(key: string | undefined, event: MouseEvent | KeyboardEvent) {
  if (!workspace.value || event.defaultPrevented || (event instanceof KeyboardEvent &&
    (event.isComposing || event.keyCode === 229 ||
      (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10"))))) return;
  if (event.target instanceof HTMLElement && event.target.closest("input, textarea")) return;
  const anchor = event.currentTarget;
  if (!(anchor instanceof HTMLElement)) return;
  const row = folderRows.value.find((row) => row.key === key);
  folderMenuTarget.value = {
    context: { workspaceId: workspace.value.id, folder: row?.folder }, key,
  };
  event.preventDefault();
  event.stopPropagation();
  await nextTick();
  folderMenu.value?.show(event instanceof MouseEvent ? event : anchor, anchor);
}

function setRowFocus(key: string) {
  focusedKey.value = key;
  if (key !== "workspace.folders") {
    selectedFolderKey.value = null;
  }
}

function handleRowFocusOut(key: string, rowEl: HTMLElement | undefined, event: FocusEvent) {
  const next = event.relatedTarget as Node | null;
  if (next && rowEl?.contains(next)) {
    return;
  }
  void nextTick(() => {
    const active = document.activeElement;
    if (active && rowEl?.contains(active)) {
      return;
    }
    if (focusedKey.value === key) {
      focusedKey.value = "";
    }
    if (key === "workspace.folders" && editingFolderKey.value === null) {
      selectedFolderKey.value = null;
    }
  });
}

function onEditorMouseDown(event: MouseEvent) {
  const target = event.target as HTMLElement | null;
  if (!target?.closest(".vs-setting-item")) {
    focusedKey.value = "";
    selectedFolderKey.value = null;
    if (
      document.activeElement instanceof HTMLElement &&
      editorRoot.value?.contains(document.activeElement)
    ) {
      document.activeElement.blur();
    }
  }
}

watch(
  () => workspace.value?.id,
  (id) => {
    if (id) workspaceService.activeWorkspaceId.value = id;
    selectedFolderKey.value = null;
    clearFolderEdit();
  },
  { immediate: true },
);

watch(
  folderRows,
  (rows) => {
    if (!rows.some(({ key }) => key === selectedFolderKey.value)) selectedFolderKey.value = null;
    if (
      editingFolderKey.value !== null &&
      !rows.some(({ key }) => key === editingFolderKey.value)
    ) {
      clearFolderEdit();
    }
  },
  { flush: "sync" },
);

watch(
  [() => workspace.value?.id, () => workspace.value?.name],
  ([id, name], [previousId]) => {
    if (id === previousId && nameError.value) return;
    nameDraft.value = name ?? "";
    nameError.value = "";
  },
  { immediate: true },
);

function onNameInput(event: Event) {
  const value = (event.target as HTMLInputElement).value;
  nameDraft.value = value;
  const trimmed = value.trim();
  if (!trimmed) {
    nameError.value = "A workspace name must be provided.";
    return;
  }
  nameError.value = "";
  const ws = workspace.value;
  if (ws && trimmed !== ws.name) {
    workspaceService.renameWorkspace(ws.id, trimmed);
  }
}

function onNameBlur() {
  const ws = workspace.value;
  if (!ws) return;
  nameDraft.value = ws.name;
  nameError.value = "";
}

function focusFolderRow(index: number) {
  const workspaceId = workspace.value?.id;
  const key = folderRows.value[index]?.key;
  void nextTick(() => {
    if (workspace.value?.id !== workspaceId) return;
    const rows = foldersRow.value?.querySelectorAll<HTMLElement>("[data-folder-key]") ?? [];
    const target = Array.from(rows).find((row) => row.dataset.folderKey === key);
    if (target && key !== undefined) {
      target.focus();
      selectedFolderKey.value = key;
      return;
    }
    addButtonWrap.value?.querySelector<HTMLElement>("button")?.focus();
  });
}

async function addFolder() {
  const ws = workspace.value;
  if (!ws) return;
  const rpc = workspaceRpc.value;
  if (!rpc) {
    folderError.value = "Remote workspace is not connected.";
    return;
  }
  folderError.value = "";
  const picked = await pickerScope.get(UiFilePickerService).pickFolder({
    title: "Add Folder to Workspace",
    initialPath: ws.folders[0],
    rpc,
  });
  if (!picked) return;
  if (workspaceService.addFolder(ws.id, picked)) {
    if (workspace.value?.id !== ws.id) return;
    const path = picked.trim();
    const index = folderRows.value.findIndex(({ folder }) => folder === path);
    if (index !== -1) focusFolderRow(index);
  } else if (workspace.value?.id === ws.id && workspaceService.getWorkspace(ws.id)?.folders.includes(picked)) {
    folderError.value = "This folder is already in the workspace.";
  }
}

async function startEditFolder(index: number) {
  const row = folderRows.value[index];
  if (!row) return;
  editingFolderKey.value = row.key;
  selectedFolderKey.value = row.key;
  folderDraft.value = row.folder;
  folderError.value = "";
  focusedKey.value = "workspace.folders";
  await nextTick();
  const inputEl = Array.isArray(folderEditInput.value)
    ? folderEditInput.value[0]
    : folderEditInput.value;
  inputEl?.focus();
  inputEl?.select();
}

function clearFolderEdit() {
  editingFolderKey.value = null;
  folderDraft.value = "";
  folderError.value = "";
}

function cancelFolderEdit(index: number) {
  clearFolderEdit();
  focusFolderRow(index);
}

function onFolderEditKeydown(index: number, event: KeyboardEvent) {
  if (event.isComposing || event.keyCode === 229) {
    if (event.key === "Enter") event.preventDefault();
    return;
  }
  if (event.key !== "Escape") return;
  event.preventDefault();
  event.stopPropagation();
  cancelFolderEdit(index);
}

function commitEditFolder() {
  const ws = workspace.value;
  if (!ws || editingFolderKey.value === null) return;
  const index = folderRows.value.findIndex(({ key }) => key === editingFolderKey.value);
  if (index === -1) return;
  const trimmed = folderDraft.value.trim();
  if (!trimmed) {
    folderError.value = "A folder path must be provided.";
    return;
  }
  if (ws.folders.some((item, idx) => idx !== index && item === trimmed)) {
    folderError.value = "This folder is already in the workspace.";
    return;
  }
  workspaceService.updateFolder(ws.id, index, trimmed);
  clearFolderEdit();
  focusFolderRow(index);
}

function removeFolder(folder: string, index: number) {
  const ws = workspace.value;
  if (!ws) return;
  workspaceService.removeFolder(ws.id, folder);
  const remainingCount = folderRows.value.length;
  if (remainingCount > 0) {
    focusFolderRow(Math.min(index, remainingCount - 1));
  } else {
    selectedFolderKey.value = null;
    void nextTick(() => {
      addButtonWrap.value?.querySelector<HTMLElement>("button")?.focus();
    });
  }
}

function onFolderRowKeydown(index: number, folder: string, event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
    event.target !== event.currentTarget || event.ctrlKey || event.metaKey ||
    event.altKey || event.shiftKey) return;
  const ws = workspace.value;
  if (!ws) return;
  if (event.key === "ArrowDown") {
    event.preventDefault();
    if (index + 1 < ws.folders.length) {
      focusFolderRow(index + 1);
    }
    return;
  }
  if (event.key === "ArrowUp") {
    event.preventDefault();
    if (index - 1 >= 0) {
      focusFolderRow(index - 1);
    }
    return;
  }
  if (event.key === "Enter" || event.key === "F2") {
    event.preventDefault();
    void startEditFolder(index);
    return;
  }
  if (event.key === "Delete" || event.key === "Backspace") {
    event.preventDefault();
    removeFolder(folder, index);
    return;
  }
  if (event.key === "Escape") {
    event.preventDefault();
    selectedFolderKey.value = null;
    (event.currentTarget as HTMLElement | null)?.blur();
  }
}

function updateInstructions(event: Event) {
  const ws = workspace.value;
  if (!ws) return;
  workspaceService.updateInstructions(ws.id, (event.target as HTMLTextAreaElement).value);
}
</script>

<template>
  <section
    ref="editorRoot"
    class="panel-fill vs-settings-editor"
    aria-label="Workspace settings"
    @mousedown="onEditorMouseDown"
  >
    <div v-if="workspace" class="vs-settings-scroll">
      <div class="vs-settings-tree-container">
        <div
          ref="nameRow"
          class="vs-setting-item vs-setting-item-text"
          :class="{
            'invalid-input': !!nameError,
            focused: focusedKey === 'workspace.name',
            mouseover: hoveredKey === 'workspace.name',
          }"
          @mousedown="setRowFocus('workspace.name')"
          @focusin="setRowFocus('workspace.name')"
          @focusout="handleRowFocusOut('workspace.name', nameRow, $event)"
          @mouseenter="hoveredKey = 'workspace.name'"
          @mouseleave="hoveredKey === 'workspace.name' && (hoveredKey = '')"
        >
          <div class="vs-setting-title">
            <span class="vs-setting-category">Workspace: </span>
            <span class="vs-setting-label">Name</span>
          </div>
          <div class="vs-setting-description">
            The display name of this workspace shown in the Conversations tree and editor tab.
          </div>
          <div class="vs-setting-value">
            <div class="vs-setting-control vs-setting-control-text" @mousedown.stop>
              <input
                :value="nameDraft"
                type="text"
                class="vs-input"
                :class="{ invalid: !!nameError }"
                aria-label="Workspace name"
                :aria-invalid="nameError ? 'true' : undefined"
                :aria-describedby="nameError ? nameErrorId : undefined"
                spellcheck="false"
                autocomplete="off"
                @focus="setRowFocus('workspace.name')"
                @input="onNameInput"
                @blur="onNameBlur"
              />
              <div v-if="nameError" :id="nameErrorId" class="vs-validation-message static" role="status">
                {{ nameError }}
              </div>
            </div>
          </div>
        </div>

        <div
          ref="foldersRow"
          class="vs-setting-item vs-setting-item-list"
          :class="{
            'invalid-input': !!folderError,
            focused: focusedKey === 'workspace.folders',
            mouseover: hoveredKey === 'workspace.folders',
          }"
          @mousedown="setRowFocus('workspace.folders')"
          @focusin="setRowFocus('workspace.folders')"
          @focusout="handleRowFocusOut('workspace.folders', foldersRow, $event)"
          @mouseenter="hoveredKey = 'workspace.folders'"
          @mouseleave="hoveredKey === 'workspace.folders' && (hoveredKey = '')"
        >
          <div class="vs-setting-title">
            <span class="vs-setting-category">Workspace: </span>
            <span class="vs-setting-label">Folders</span>
          </div>
          <div class="vs-setting-description">
            Folders included in this workspace. The first folder is used as the primary working
            directory for relative paths and shell commands.
          </div>
          <div class="vs-setting-value">
            <div class="vs-setting-control vs-setting-control-list" @mousedown.stop>
              <div class="vs-setting-list-widget" role="list" aria-label="Workspace folders"
                @contextmenu="openFolderMenu(undefined, $event)">
                <template v-for="({ folder, key }, index) in folderRows" :key="key">
                  <form
                    v-if="editingFolderKey === key"
                    class="vs-setting-list-edit-row"
                    @submit.prevent="commitEditFolder"
                  >
                    <input
                      ref="folderEditInput"
                      v-model="folderDraft"
                      type="text"
                      class="vs-input vs-setting-list-input"
                      :class="{ invalid: !!folderError }"
                      aria-label="Edit folder path"
                      :aria-invalid="folderError ? 'true' : undefined"
                      :aria-describedby="folderError ? folderErrorId : undefined"
                      spellcheck="false"
                      autocomplete="off"
                      @focus="setRowFocus('workspace.folders')"
                      @input="folderError = ''"
                      @keydown="onFolderEditKeydown(index, $event)"
                    />
                    <Button type="submit" variant="primary" class="vs-setting-list-ok">OK</Button>
                    <Button type="button" variant="secondary" @click="cancelFolderEdit(index)">
                      Cancel
                    </Button>
                  </form>
                  <div
                    v-else
                    class="vs-setting-list-row"
                    :class="{ selected: selectedFolderKey === key }"
                    role="listitem"
                    :data-folder-key="key"
                    :tabindex="
                      selectedFolderKey === key || (selectedFolderKey === null && index === 0)
                        ? 0
                        : -1
                    "
                    @focus="
                      setRowFocus('workspace.folders');
                      selectedFolderKey = key;
                    "
                    @click="selectedFolderKey = key"
                    @dblclick="startEditFolder(index)"
                    @contextmenu="openFolderMenu(key, $event)"
                    @keydown="openFolderMenu(key, $event); onFolderRowKeydown(index, folder, $event)"
                  >
                    <span class="vs-setting-list-value">{{ folder }}</span>
                    <span v-if="index === 0" class="vs-setting-list-sibling">primary</span>
                    <div class="vs-setting-list-actions">
                      <IconButton
                        icon="i-codicon-edit"
                        :label="`Edit folder ${folder}`"
                        @click.stop="startEditFolder(index)"
                      />
                      <IconButton
                        icon="i-codicon-close"
                        :label="`Remove folder ${folder}`"
                        :disabled="!workspace.folders.some((item) => item !== folder)"
                        @click.stop="removeFolder(folder, index)"
                      />
                    </div>
                  </div>
                </template>
              </div>
              <div v-if="folderError" :id="folderErrorId" class="vs-validation-message static" role="status">
                {{ folderError }}
              </div>
              <div ref="addButtonWrap" class="vs-setting-list-new-row">
                <Button variant="secondary" class="vs-setting-list-add-btn" @click="addFolder">
                  Add Folder…
                </Button>
              </div>
            </div>
          </div>
        </div>

        <div
          ref="agentRow"
          class="vs-setting-item vs-setting-item-enum"
          :class="{ focused: focusedKey === 'workspace.defaultPreset' }"
          @mousedown="setRowFocus('workspace.defaultPreset')"
          @focusin="setRowFocus('workspace.defaultPreset')"
          @focusout="handleRowFocusOut('workspace.defaultPreset', agentRow, $event)"
        >
          <div class="vs-setting-title">
            <span class="vs-setting-category">Workspace: </span>
            <span class="vs-setting-label">Default Coding Agent</span>
          </div>
          <div class="vs-setting-description">
            The coding agent used for new conversations in this workspace.
          </div>
          <div class="vs-setting-value">
            <WorkspaceAgentSelect
              :key="workspace.id"
              v-model="defaultPreset"
              :presets="presets"
              :loading="loadingPresets"
              @open="!loadingPresets && loadPresets()"
            />
          </div>
          <Notice v-if="presetError" severity="error" class="workspace-agent-error">
            {{ presetError }}
            <template #actions>
              <button type="button" class="workspace-agent-retry" :disabled="loadingPresets" @click="loadPresets">Retry</button>
            </template>
          </Notice>
        </div>

        <div
          ref="instructionsRow"
          class="vs-setting-item vs-setting-item-multiline"
          :class="{
            focused: focusedKey === 'workspace.instructions',
            mouseover: hoveredKey === 'workspace.instructions',
          }"
          @mousedown="setRowFocus('workspace.instructions')"
          @focusin="setRowFocus('workspace.instructions')"
          @focusout="handleRowFocusOut('workspace.instructions', instructionsRow, $event)"
          @mouseenter="hoveredKey = 'workspace.instructions'"
          @mouseleave="hoveredKey === 'workspace.instructions' && (hoveredKey = '')"
        >
          <div class="vs-setting-title">
            <span class="vs-setting-category">Workspace: </span>
            <span class="vs-setting-label">Instructions</span>
          </div>
          <div class="vs-setting-description">
            Custom instructions injected into the system prompt for every conversation in this
            workspace (similar to <code>AGENTS.md</code>).
          </div>
          <div class="vs-setting-value">
            <div class="vs-setting-control vs-setting-control-multiline" @mousedown.stop>
              <textarea
                :value="workspace.instructions"
                class="vs-input vs-textarea"
                aria-label="Workspace instructions"
                rows="8"
                placeholder="Enter workspace instructions for the model…"
                @focus="setRowFocus('workspace.instructions')"
                @input="updateInstructions"
              />
            </div>
          </div>
        </div>
      </div>
    </div>
    <Notice v-else class="workspace-unavailable">This workspace is no longer available.</Notice>
    <ContextMenu ref="folderMenu" label="Workspace folder actions" :groups="folderMenuGroups"
      :on-error="(error) => { folderError = error instanceof Error ? error.message : String(error); }" />
  </section>
</template>

<style scoped>
.workspace-unavailable {
  margin: 24px 38px;
}

.workspace-agent-error {
  margin-top: 6px;
}

.workspace-agent-retry {
  padding: 0 4px;
  color: var(--accent);
}

.vs-settings-editor {
  background: var(--bg);
}

.vs-settings-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
}

.vs-settings-tree-container {
  max-width: 1400px;
  margin: 0 auto;
  padding: 14px 24px 32px;
  box-sizing: border-box;
}

.vs-setting-item {
  position: relative;
  padding: 12px 14px 18px;
  line-height: 1.4em;
  outline-offset: -1px;
}

.vs-setting-item.vs-setting-item-list {
  padding-bottom: 26px;
}

.vs-setting-item:not(.focused):hover {
  background-color: #ffffff07;
}

:global(:root[data-theme="light"]) .vs-setting-item:not(.focused):hover {
  background-color: #00000007;
}

.vs-setting-item.focused {
  background-color: #ffffff0c;
  outline: 1px solid var(--selection-border);
}

:global(:root[data-theme="light"]) .vs-setting-item.focused {
  background-color: #0000000a;
}

.vs-setting-title {
  display: inline-block;
  padding-bottom: 2px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.vs-setting-category,
.vs-setting-label {
  font-weight: 600;
  color: var(--strong);
  user-select: text;
}

.vs-setting-category {
  opacity: 0.9;
}

.vs-setting-label {
  margin-right: 7px;
}

.vs-setting-description {
  margin-top: -1px;
  color: var(--fg);
  opacity: 0.9;
  user-select: text;
}

.vs-setting-description code {
  line-height: 15px;
  font-family: "SFMono-Regular", Consolas, "Liberation Mono", monospace;
  font-size: 11px;
  color: var(--muted);
  background-color: var(--raised);
  padding: 1px 3px;
  border-radius: 4px;
  border: 1px solid var(--border);
}

.vs-setting-value {
  margin-top: 9px;
  display: flex;
}

.vs-setting-control {
  position: relative;
}

.vs-setting-control-text {
  width: 420px;
  max-width: 100%;
}

.vs-setting-control-list {
  width: 100%;
  max-width: 640px;
}

.vs-setting-control-multiline {
  width: 100%;
  max-width: 640px;
}

.vs-input {
  display: block;
  box-sizing: border-box;
  width: 100%;
  height: 26px;
  padding: 4px 6px;
  border-radius: 4px;
  background-color: var(--input);
  color: var(--fg);
  border: 1px solid var(--control-border);
  font: inherit;
}

.vs-input:focus {
  outline: 1px solid var(--selection-border);
  outline-offset: -1px;
}

.vs-input.invalid {
  border-color: var(--error-border);
  outline-color: var(--error-border);
}

.vs-textarea {
  height: auto;
  min-height: 140px;
  line-height: 1.5;
  resize: vertical;
}

.vs-validation-message {
  position: absolute;
  left: 0;
  width: 100%;
  padding: 5px 6px;
  box-sizing: border-box;
  margin-top: -1px;
  z-index: 2;
  font-size: 12px;
  line-height: 17px;
  background-color: var(--error-bg);
  color: var(--error-fg);
  border: 1px solid var(--error-border);
}

.vs-validation-message.static {
  position: static;
  margin-top: 4px;
}

.vs-setting-list-widget {
  margin-bottom: 1px;
  padding: 1px;
}

.vs-setting-list-row {
  position: relative;
  display: flex;
  align-items: center;
  max-height: 24px;
  min-height: 24px;
  line-height: 24px;
  padding: 0 4px;
  cursor: pointer;
  user-select: none;
  outline: none;
}

.vs-setting-list-row:nth-child(odd):not(:hover):not(:focus):not(.selected) {
  background-color: rgba(130, 130, 130, 0.04);
}

.vs-setting-list-row:hover {
  background-color: var(--hover);
  color: var(--fg);
}

.vs-setting-list-row.selected:focus {
  background-color: var(--active-selection);
  color: var(--strong);
}

.vs-setting-list-row.selected:not(:focus) {
  background-color: var(--selected);
  color: var(--strong);
}

.vs-setting-list-value {
  display: inline-block;
  line-height: 24px;
  min-height: 24px;
  margin-left: 2px;
  margin-right: 3px;
  padding-right: 8px;
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
  font-family: "SFMono-Regular", Consolas, "Liberation Mono", monospace;
  font-size: 12px;
}

.vs-setting-list-sibling {
  opacity: 0.7;
  margin-left: 0.5em;
  font-size: 0.9em;
  line-height: 24px;
  white-space: pre;
  padding-right: 48px;
}

.vs-setting-list-actions {
  display: none;
  position: absolute;
  right: 2px;
  top: 1px;
  align-items: center;
  gap: 2px;
}

.vs-setting-list-row:hover .vs-setting-list-actions,
.vs-setting-list-row.selected .vs-setting-list-actions,
.vs-setting-list-row:focus-within .vs-setting-list-actions {
  display: flex;
}

.vs-setting-list-actions :deep(.icon-button) {
  width: 20px;
  height: 20px;
  padding: 2px;
  font-size: 14px;
}

.vs-setting-list-edit-row {
  display: flex;
  align-items: center;
  padding: 2px 0;
}

.vs-setting-list-input {
  height: 24px;
  flex: 1;
  margin-right: 4px;
  font-family: "SFMono-Regular", Consolas, "Liberation Mono", monospace;
  font-size: 12px;
}

.vs-setting-list-ok {
  margin: 0 4px 0 0;
}

.vs-setting-list-edit-row :deep(.primary-button),
.vs-setting-list-edit-row :deep(.secondary-button),
.vs-setting-list-add-btn {
  width: initial;
  min-width: initial;
  height: 24px;
  padding: 3px 8px;
  font-size: 12px;
  line-height: 16px;
}

.vs-setting-list-add-btn {
  margin-top: 4px;
  margin-right: 4px;
}
</style>
