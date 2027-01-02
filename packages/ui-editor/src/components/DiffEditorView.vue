<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import * as monaco from "monaco-editor";
import { ensureMonacoWorkers } from "../monaco-environment.ts";
import { fileEditorModel } from "../file-model.ts";
import { resolveEditorOptions } from "../editor-options.ts";
import { DiffEditorOptionsField, EditorLanguageSettingsField, EditorOptionsField } from "../config.ts";
import { useService } from "@harness/ui-di";
import { UiConfigService } from "@harness/config/ui";
import { UiNotificationService } from "@harness/ui-notifications";
import { formatKeybinding } from "@harness/ui-keybindings";
import { TabContext, UiTabsService } from "@harness/ui-tabs";
import { UiThemeService } from "@harness/ui-theme";
import { UiEditorService } from "../service.ts";
import type { EditorDocument } from "../types.ts";
import {
  bindFileEditorTab,
  resolveEditorTabDocument,
  type DiffEditorTabDescriptor,
} from "../tabs/FileEditorTab.ts";

ensureMonacoWorkers();

const context = useService(TabContext) as TabContext<DiffEditorTabDescriptor>;
const files = useService(UiEditorService);
const config = useService(UiConfigService);
const notifications = useService(UiNotificationService);
const tabs = useService(UiTabsService);
const themeService = useService(UiThemeService);
const saveShortcut = formatKeybinding("mod+s");
const original = computed(() =>
  resolveEditorTabDocument(files, context.descriptor.originalPath, context.descriptor.originalDocumentId),
);
const modified = computed(() =>
  resolveEditorTabDocument(files, context.descriptor.path, context.descriptor.documentId),
);
if (!original.value && context.descriptor.originalPath !== undefined) {
  void files.openDocument(context.descriptor.originalPath).catch(() => undefined);
}
if (!modified.value && context.descriptor.path !== undefined) {
  void files.openDocument(context.descriptor.path).catch(() => undefined);
}
const isDirty = computed(() => modified.value !== undefined && files.isDirty(modified.value.path));
const canSaveModified = computed(() =>
  Boolean(
    modified.value &&
      !modified.value.loading &&
      !modified.value.offline &&
      modified.value.capabilities.write &&
      !modified.value.error,
  ),
);
const sides = computed(() => [
  { document: original.value, label: "Original file" },
  { document: modified.value, label: "Modified file" },
]);
const errors = computed(() => sides.value.filter((side) => side.document?.error));
const offlineSides = computed(() =>
  sides.value.filter((side) => side.document?.offline && !side.document?.error),
);
const unavailable = computed(() => sides.value.filter((side) => side.document?.binary || side.document?.tooLarge));
const showLoadingProgress = ref(false);
const baseEditorOptions = config.use(EditorOptionsField);
const baseDiffOptions = config.use(DiffEditorOptionsField);
const languageSettings = config.use(EditorLanguageSettingsField);
const editorOptions = computed(() => ({
  ...baseEditorOptions.value,
  ...(modified.value
    ? languageSettings.value?.[modified.value.language]?.options
    : undefined),
}));
const diffOptions = computed<monaco.editor.IDiffEditorConstructionOptions>(() => ({
  ...resolveEditorOptions(editorOptions.value),
  ignoreTrimWhitespace: true,
  renderSideBySide: true,
  diffWordWrap: "inherit",
  renderIndicators: true,
  ...baseDiffOptions.value,
  ...(modified.value
    ? languageSettings.value?.[modified.value.language]?.diffOptions
    : undefined),
  automaticLayout: true,
  originalEditable: false,
  readOnly: Boolean(
    modified.value?.loading ||
      modified.value?.offline ||
      !(modified.value?.capabilities.write ?? false) ||
      modified.value?.error ||
      modified.value?.binary ||
      modified.value?.tooLarge,
  ),
}));
const theme = computed(() =>
  themeService.name.value ?? (themeService.theme.value === "dark" ? "vs-dark" : "vs"),
);
const container = ref<HTMLElement | null>(null);
let diff: monaco.editor.IStandaloneDiffEditor | undefined;
let unregisterEditor: (() => void) | undefined;
let unregisterDiff: (() => void) | undefined;

async function save() {
  if (!modified.value || modified.value.offline || !modified.value.capabilities.write) return;
  try {
    await files.saveDocument(modified.value.path);
  } catch (error) {
    notifications.error(error instanceof Error ? error.message : "Failed to save file");
  }
}

function saveAndFocus() {
  void save();
  diff?.getModifiedEditor().focus();
}

async function reload(source: EditorDocument | undefined, preserveDirtyDraft = false) {
  if (!source || source.loading) return;
  const focused = document.activeElement;
  await files.reloadDocument(source.path, { preserveDirtyDraft });
  await nextTick();
  if (
    !source.error && !unavailable.value.length &&
    (document.activeElement === focused || document.activeElement === document.body)
  ) {
    (source === original.value ? diff?.getOriginalEditor() : diff?.getModifiedEditor())?.focus();
  }
}

async function reconnectOffline() {
  const targets = offlineSides.value
    .map((side) => side.document)
    .filter((doc): doc is EditorDocument => Boolean(doc && !doc.loading));
  await Promise.all(
    targets.map((doc) => files.reloadDocument(doc.path, { preserveDirtyDraft: true })),
  );
}

function mountDiff() {
  if (diff || !container.value || !original.value || !modified.value) return;
  bindFileEditorTab(tabs, files, context.tab, modified.value, [original.value, modified.value]);
  monaco.editor.setTheme(theme.value);
  const originalModel = files[fileEditorModel](original.value, monaco);
  const modifiedModel = files[fileEditorModel](modified.value, monaco);
  diff = monaco.editor.createDiffEditor(container.value, {
    ...diffOptions.value,
    originalAriaLabel: "Original editor content",
    modifiedAriaLabel: "Modified editor content",
    scrollBeyondLastLine: false,
  });
  for (const model of new Set([originalModel, modifiedModel])) {
    const listener = model.onWillDispose(() => diff?.setModel(null));
    diff.onDidDispose(() => listener.dispose());
  }
  diff.setModel({ original: originalModel, modified: modifiedModel });
  const modifiedEditor = diff.getModifiedEditor();
  modifiedEditor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => void save());
  unregisterEditor = files.notifyEditorMounted(
    modified.value.path,
    modifiedEditor,
    context.tab.tabId,
  );
  unregisterDiff = files.notifyDiffMounted(modifiedEditor, {
    diffEditor: diff,
    originalPath: original.value.path,
  });
}

onMounted(() => {
  mountDiff();
});

watch([original, modified], ([orig, mod]) => {
  if (orig && mod && container.value && !diff) mountDiff();
});

watch(diffOptions, (value) => diff?.updateOptions(value), { deep: true });
watch(theme, (value) => monaco.editor.setTheme(value));
watch(
  () => Boolean(original.value?.loading || modified.value?.loading),
  (loading, _, onCleanup) => {
    showLoadingProgress.value = false;
    if (!loading) return;
    const timer = setTimeout(() => { showLoadingProgress.value = true; }, 200);
    onCleanup(() => clearTimeout(timer));
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  unregisterDiff?.();
  unregisterEditor?.();
  diff?.setModel(null);
  diff?.dispose();
  diff = undefined;
});
</script>

<template>
  <div class="diff-editor-view">
    <div v-if="showLoadingProgress" class="diff-editor-progress" role="progressbar" aria-label="Loading comparison" />
    <div v-if="offlineSides.length" class="diff-editor-banner" role="status">
      <span>Target is offline. Editing is disabled until reconnected.</span>
      <div class="diff-editor-banner-actions">
        <button
          type="button"
          :disabled="offlineSides.every((side) => side.document?.loading)"
          @click="reconnectOffline"
        >
          Reconnect
        </button>
      </div>
    </div>
    <div v-for="side in errors" :key="side.label" class="diff-editor-banner" role="alert">
      <span>{{ side.label }}: {{ side.document?.error }}</span>
      <button type="button" :disabled="side.document?.loading" @click="reload(side.document, true)">Retry</button>
    </div>
    <div v-if="!original?.error && (original?.externalDeleted || original?.externalChanged)" class="diff-editor-banner" role="status">
      <span v-if="original.externalDeleted">Original file was deleted on disk.</span>
      <span v-else>Original file changed on disk while it has unsaved edits.</span>
      <button type="button" :disabled="original.loading" @click="reload(original)">Reload</button>
    </div>
    <div v-if="!modified?.error && (modified?.externalDeleted || modified?.externalChanged)" class="diff-editor-banner" role="status">
      <span v-if="modified.externalDeleted">File was deleted on disk.</span>
      <span v-else>File changed on disk while you have unsaved edits.</span>
      <div class="diff-editor-banner-actions">
        <button v-if="!modified.externalDeleted" type="button" :disabled="modified.loading" @click="reload(modified)">Reload</button>
        <button type="button" :disabled="!canSaveModified" @click="saveAndFocus">Save</button>
      </div>
    </div>
    <div v-if="unavailable.length" class="diff-editor-placeholder" role="status">
      <div v-for="side in unavailable" :key="side.label">
        <span v-if="side.document?.binary">{{ side.label }} is a binary file and cannot be compared as text.</span>
        <span v-else>{{ side.label }} is too large to compare in the browser.</span>
        <button type="button" :disabled="side.document?.loading" @click="reload(side.document, true)">Retry</button>
      </div>
    </div>
    <div v-show="!unavailable.length" ref="container" class="diff-editor-monaco" />
    <div v-if="isDirty" class="diff-editor-statusbar">
      <span>Unsaved changes</span>
      <button type="button" :disabled="!canSaveModified" @click="saveAndFocus">Save ({{ saveShortcut }})</button>
    </div>
  </div>
</template>

<style scoped>
/*
 * UI reference skill: vscode-ui
 * Reference revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e
 * Reference components: Button.
 * Adaptation: Compact recovery actions above the comparison editor.
 * Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT License.
 */
.diff-editor-view {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
  min-width: 0;
  position: relative;
}

.diff-editor-progress {
  position: absolute;
  inset: 0 0 auto;
  z-index: 1;
  height: 2px;
  overflow: hidden;
  pointer-events: none;
}

.diff-editor-progress::before {
  content: "";
  display: block;
  width: 25%;
  height: 100%;
  background: var(--accent);
  animation: diff-editor-progress 1.2s ease-in-out infinite;
}

@keyframes diff-editor-progress {
  from { transform: translateX(-100%); }
  to { transform: translateX(400%); }
}

@media (prefers-reduced-motion: reduce) {
  .diff-editor-progress::before { width: 100%; animation: none; }
}

.diff-editor-placeholder {
  box-sizing: border-box;
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 16px;
  min-height: 0;
  padding: 24px;
  overflow: auto;
  overflow-wrap: anywhere;
  text-align: center;
  color: var(--muted);
  font-size: 13px;
  user-select: text;
  -webkit-user-select: text;
}

.diff-editor-placeholder > div {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
}

.diff-editor-monaco {
  flex: 1;
  min-height: 0;
  min-width: 0;
}

.diff-editor-banner {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  gap: 6px 12px;
  align-items: center;
  padding: 6px 12px;
  font-size: 12px;
  background: var(--warning-bg);
  color: var(--fg);
  border-bottom: 1px solid var(--border);
}

.diff-editor-banner-actions {
  display: flex;
  gap: 8px;
  margin-left: auto;
}

.diff-editor-banner > span {
  min-width: 0;
  overflow-wrap: anywhere;
  user-select: text;
  -webkit-user-select: text;
}

.diff-editor-banner button,
.diff-editor-statusbar button,
.diff-editor-placeholder button {
  box-sizing: border-box;
  border: 1px solid var(--control-border);
  border-radius: 2px;
  padding: 3px 6px;
  color: var(--fg);
  background: var(--raised);
  font: inherit;
  line-height: 14px;
  cursor: pointer;
  white-space: nowrap;
}

.diff-editor-banner button:hover,
.diff-editor-statusbar button:hover,
.diff-editor-placeholder button:hover {
  background: var(--hover);
}

.diff-editor-banner button:focus-visible,
.diff-editor-statusbar button:focus-visible,
.diff-editor-placeholder button:focus-visible {
  outline: 1px solid var(--accent);
  outline-offset: 2px;
}

.diff-editor-view button:disabled {
  opacity: 0.4;
  cursor: default;
}

.diff-editor-statusbar {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  gap: 4px 12px;
  align-items: center;
  justify-content: space-between;
  padding: 4px 12px;
  font-size: 11px;
  border-top: 1px solid var(--border);
  background: var(--raised);
}
</style>
