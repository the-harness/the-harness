<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import * as monaco from "monaco-editor";
import { StandaloneServices } from "monaco-editor/esm/vs/editor/standalone/browser/standaloneServices.js";
import { IConfigurationService } from "monaco-editor/esm/vs/platform/configuration/common/configuration.js";
import { FsService } from "@harness/fs";
import { useService } from "@harness/ui-di";
import { UiConfigService } from "@harness/config/ui";
import { EditorLanguageSettingsField, EditorOptionsField, UiEditorService } from "@harness/ui-editor";
import { formatKeybinding } from "@harness/ui-keybindings";
import { UiNotificationService } from "@harness/ui-notifications";
import { TabContext, UiTabsService } from "@harness/ui-tabs";
import { UiThemeService } from "@harness/ui-theme";
import { bindWorkspaceRename } from "../workspace-rename.ts";
import { fileEditorModel } from "../file-model.ts";
import { resolveEditorOptions } from "../editor-options.ts";
import { ensureMonacoWorkers } from "../monaco-environment.ts";
import {
  bindFileEditorTab,
  resolveEditorTabDocument,
  type FileEditorTabDescriptor,
} from "../tabs/FileEditorTab.ts";

ensureMonacoWorkers();

const tabContext = useService(TabContext) as TabContext<FileEditorTabDescriptor>;
const editorService = useService(UiEditorService);
const fs = useService(FsService);
let unbindRename: (() => void) | undefined;
const tabs = useService(UiTabsService);
const config = useService(UiConfigService);
const themeService = useService(UiThemeService);
const notifications = useService(UiNotificationService);

const saveShortcut = formatKeybinding("mod+s");
const containerRef = ref<HTMLElement | null>(null);
const showLoadingProgress = ref(false);
let editorInstance: monaco.editor.IStandaloneCodeEditor | null = null;
let modelInstance: monaco.editor.ITextModel | null = null;
let unregisterCompat: (() => void) | null = null;
let layoutObserver: ResizeObserver | undefined;

const doc = computed(() =>
  resolveEditorTabDocument(editorService, tabContext.descriptor.path, tabContext.descriptor.documentId),
);
if (!doc.value && tabContext.descriptor.path !== undefined) {
  void editorService.openDocument(tabContext.descriptor.path).catch(() => undefined);
}
const isDirty = computed(() => doc.value !== undefined && editorService.isDirty(doc.value.path));
const isPreview = computed(() => doc.value !== undefined && editorService.previewPath.value === doc.value.key);
const canSave = computed(() =>
  Boolean(doc.value && !doc.value.loading && !doc.value.offline && doc.value.capabilities.write && !doc.value.error),
);
const showEditor = computed(() => {
  const source = doc.value;
  return Boolean(source && !source.error && !source.tooLarge && !source.binary);
});
const baseEditorOptions = config.use(EditorOptionsField);
const languageSettings = config.use(EditorLanguageSettingsField);
const editorConfig = computed<Record<string, unknown>>(() => {
  const language = doc.value?.language;
  return {
    ...baseEditorOptions.value,
    ...(language ? languageSettings.value?.[language]?.options : undefined),
  };
});
const wordBasedSuggestions = computed(
  () =>
    (editorConfig.value.wordBasedSuggestions as
      | monaco.editor.IGlobalEditorOptions["wordBasedSuggestions"]
      | undefined) ?? "matchingDocuments",
);
const editorOptions = computed<monaco.editor.IStandaloneEditorConstructionOptions>(() => ({
  ...resolveEditorOptions(editorConfig.value),
  readOnly: Boolean(doc.value?.loading || doc.value?.offline || !(doc.value?.capabilities.write ?? false)),
}));

function applyEditorOptions() {
  if (!modelInstance || !editorInstance) return;
  editorInstance.updateOptions(editorOptions.value);
  // Monaco's word completion provider reads shared configuration instead of editor options.
  // Every write fires a change event that drops Monaco's cached model options, so skip no-ops.
  const configuration = StandaloneServices.get(IConfigurationService) as {
    getValue(key: string, overrides?: { overrideIdentifier: string }): unknown;
    updateValue(key: string, value: Record<string, unknown>): Promise<void>;
  };
  const language = modelInstance.getLanguageId();
  const wordBasedSuggestionsKey = "editor.wordBasedSuggestions";
  if (
    configuration.getValue(wordBasedSuggestionsKey, { overrideIdentifier: language }) !==
    wordBasedSuggestions.value
  ) {
    const languageKey = `[${language}]`;
    void configuration.updateValue(languageKey, {
      ...(configuration.getValue(languageKey) as Record<string, unknown> | undefined),
      [wordBasedSuggestionsKey]: wordBasedSuggestions.value,
    });
  }
  modelInstance.updateOptions({
    tabSize: editorOptions.value.tabSize,
    indentSize: "tabSize",
    insertSpaces: editorOptions.value.insertSpaces,
  });
}

function monacoTheme(theme: "dark" | "light"): string {
  return themeService.name.value ?? (theme === "dark" ? "vs-dark" : "vs");
}

function layoutEditor() {
  const container = containerRef.value;
  if (!container?.isConnected) return;
  const { clientWidth: width, clientHeight: height } = container;
  // Detached Dockview panels must retain their last visible size.
  if (width > 0 && height > 0) editorInstance?.layout({ width, height });
}

async function handleSave() {
  if (!doc.value || doc.value.offline || !doc.value.capabilities.write) return;
  try {
    await editorService.saveDocument(doc.value.path);
  } catch (error) {
    notifications.error(error instanceof Error ? error.message : "Failed to save file");
  }
}

function handleSaveButton() {
  void handleSave();
  editorInstance?.focus();
}

async function handleReload(preserveDirtyDraft = false) {
  const source = doc.value;
  if (!source || source.loading) return;
  const focused = document.activeElement;
  await editorService.reloadDocument(source.path, { preserveDirtyDraft });
  await nextTick();
  if (
    showEditor.value &&
    (document.activeElement === focused || document.activeElement === document.body)
  ) editorInstance?.focus();
}

function mountEditor() {
  const source = doc.value;
  if (editorInstance || !containerRef.value || !source) return;
  bindFileEditorTab(tabs, editorService, tabContext.tab, source);

  monaco.editor.setTheme(monacoTheme(themeService.theme.value));
  modelInstance = editorService[fileEditorModel](source, monaco);
  editorInstance = monaco.editor.create(containerRef.value, {
    model: modelInstance,
    scrollBeyondLastLine: false,
    ...editorOptions.value,
  });
  unbindRename = bindWorkspaceRename(
    editorService,
    fs,
    editorInstance,
    (message) => notifications.error(message),
    { isPathInScope: (path) => editorService.isPathInScope(path) },
  );
  applyEditorOptions();
  layoutObserver = new ResizeObserver(layoutEditor);
  layoutObserver.observe(containerRef.value);
  layoutEditor();

  editorInstance.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
    void handleSave();
  });

  unregisterCompat = editorService.notifyEditorMounted(source.path, editorInstance, tabContext.tab.tabId);
}

onMounted(() => {
  mountEditor();
});

watch(doc, (source) => {
  if (source && containerRef.value && !editorInstance) mountEditor();
});

watch(
  () => monacoTheme(themeService.theme.value),
  (theme) => {
    monaco.editor.setTheme(theme);
  },
);

watch(
  () => doc.value?.loading,
  (loading, _, onCleanup) => {
    showLoadingProgress.value = false;
    if (!loading) return;
    const timer = setTimeout(() => {
      showLoadingProgress.value = true;
    }, 200);
    onCleanup(() => clearTimeout(timer));
  },
  { immediate: true },
);

watch(
  () => doc.value?.language,
  () => {
    applyEditorOptions();
  },
);

watch(
  [() => tabs.groups.value.some((group) => group.activeTabId === tabContext.tab.tabId), showEditor],
  ([active, visible]) => {
    if (active && visible) layoutEditor();
  },
  { flush: "post" },
);

watch([editorOptions, wordBasedSuggestions], applyEditorOptions, { deep: true });

onBeforeUnmount(() => {
  unbindRename?.();
  layoutObserver?.disconnect();
  unregisterCompat?.();
  unregisterCompat = null;
  editorInstance?.setModel(null);
  editorInstance?.dispose();
  editorInstance = null;
  modelInstance = null;
});
</script>

<template>
  <div class="file-editor-view" :class="{ 'is-preview': isPreview }">
    <div
      v-if="showLoadingProgress"
      class="file-editor-progress"
      role="progressbar"
      aria-label="Loading file"
    />
    <div v-if="doc?.offline && !doc?.error" class="file-editor-banner" role="status">
      <span>Target is offline. Editing is disabled until reconnected.</span>
      <div class="file-editor-banner-actions">
        <button type="button" :disabled="doc.loading" @click="handleReload(isDirty)">Reconnect</button>
      </div>
    </div>
    <div v-if="doc?.externalDeleted || doc?.externalChanged" class="file-editor-banner">
      <span v-if="doc.externalDeleted">File was deleted on disk.</span>
      <span v-else>File changed on disk while you have unsaved edits.</span>
      <div class="file-editor-banner-actions">
        <button v-if="!doc.externalDeleted" type="button" :disabled="doc.loading" @click="handleReload(false)">Reload</button>
        <button type="button" :disabled="!canSave" @click="handleSaveButton">Save</button>
      </div>
    </div>

    <div v-if="doc?.error" class="file-editor-placeholder is-error" role="alert">
      <span>{{ doc.error }}</span>
      <button type="button" :disabled="doc.loading" @click="handleReload(isDirty)">Retry</button>
    </div>
    <div v-else-if="doc?.tooLarge" class="file-editor-placeholder">
      <span>File is too large to edit in browser ({{ (doc.size / 1024 / 1024).toFixed(2) }} MB).</span>
      <button type="button" :disabled="doc.loading" @click="handleReload(false)">Retry</button>
    </div>
    <div v-else-if="doc?.binary" class="file-editor-placeholder">
      <span>Binary file cannot be displayed in the text editor.</span>
      <button type="button" :disabled="doc.loading" @click="handleReload(false)">Retry</button>
    </div>

    <div v-show="showEditor" ref="containerRef" class="file-editor-monaco" />

    <div v-if="isDirty" class="file-editor-statusbar">
      <span>Unsaved changes</span>
      <button type="button" :disabled="!canSave" @click="handleSaveButton">Save ({{ saveShortcut }})</button>
    </div>
  </div>
</template>

<style scoped>
/*
 * UI reference skill: vscode-ui
 * Reference revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e
 * Reference components: Button.
 * Adaptation: Compact secondary file recovery actions in wrapping editor banners and status rows.
 * Copyright (c) Microsoft Corporation. All rights reserved. Licensed under the MIT License.
 */
.file-editor-view {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
  min-width: 0;
  position: relative;
}

.file-editor-progress {
  position: absolute;
  inset: 0 0 auto;
  z-index: 1;
  height: 2px;
  overflow: hidden;
  pointer-events: none;
}

.file-editor-progress::before {
  content: "";
  display: block;
  width: 25%;
  height: 100%;
  background: var(--accent);
  animation: file-editor-progress 1.2s ease-in-out infinite;
}

@keyframes file-editor-progress {
  from {
    transform: translateX(-100%);
  }
  to {
    transform: translateX(400%);
  }
}

@media (prefers-reduced-motion: reduce) {
  .file-editor-progress::before {
    width: 100%;
    animation: none;
  }
}

.file-editor-banner {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  gap: 6px 12px;
  align-items: center;
  justify-content: space-between;
  padding: 6px 12px;
  font-size: 12px;
  background: var(--warning-bg);
  color: var(--fg);
  border-bottom: 1px solid var(--border);
}

.file-editor-banner-actions {
  display: flex;
  flex: none;
  gap: 8px;
  margin-left: auto;
}

.file-editor-banner button,
.file-editor-placeholder button,
.file-editor-statusbar button {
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

.file-editor-banner button:hover,
.file-editor-placeholder button:hover,
.file-editor-statusbar button:hover {
  background: var(--hover);
}

.file-editor-banner button:focus-visible,
.file-editor-placeholder button:focus-visible,
.file-editor-statusbar button:focus-visible {
  outline: 1px solid var(--accent);
  outline-offset: 2px;
}

.file-editor-view button:disabled {
  opacity: 0.4;
  cursor: default;
}

.file-editor-monaco {
  flex: 1;
  min-height: 0;
  width: 100%;
}

.file-editor-placeholder {
  box-sizing: border-box;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 12px;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  color: var(--muted);
  padding: 24px;
  min-height: 0;
  overflow: auto;
  overflow-wrap: anywhere;
  text-align: center;
  user-select: text;
  -webkit-user-select: text;
}

.file-editor-placeholder.is-error {
  flex-direction: column;
  gap: 12px;
  color: var(--red);
}

.file-editor-statusbar {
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
