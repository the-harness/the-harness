<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import * as monaco from "monaco-editor";
import { ensureMonacoWorkers } from "../monaco-environment.ts";
import { fileEditorModel } from "../file-model.ts";
import { DiffEditorOptionsField, EditorLanguageSettingsField } from "../config.ts";
import { useService } from "@harness/ui-di";
import { UiConfigService } from "@harness/ui-config";
import { UiNotificationService } from "@harness/ui-notifications";
import { TabContext, UiWorkbenchService } from "@harness/ui-workbench";
import { UiEditorService } from "../index.ts";
import type { DiffEditorTabDescriptor } from "../tabs/FileEditorTab.ts";

ensureMonacoWorkers();

const context = useService(TabContext) as TabContext<DiffEditorTabDescriptor>;
const files = useService(UiEditorService);
const config = useService(UiConfigService);
const notifications = useService(UiNotificationService);
const workbench = useService(UiWorkbenchService);
const original = computed(() => files.getDocumentById(context.descriptor.originalDocumentId));
const modified = computed(() => files.getDocumentById(context.descriptor.documentId));
const ignoreTrimWhitespace = computed(() =>
  (modified.value && config.get(EditorLanguageSettingsField)?.[modified.value.language]?.diffOptions?.ignoreTrimWhitespace)
    ?? config.get(DiffEditorOptionsField)?.ignoreTrimWhitespace ?? true,
);
const theme = computed(() =>
  workbench.themeName.value ?? (workbench.theme.value === "dark" ? "vs-dark" : "vs"),
);
const container = ref<HTMLElement | null>(null);
let diff: monaco.editor.IStandaloneDiffEditor | undefined;
let unregisterEditor: (() => void) | undefined;

async function save() {
  if (!modified.value) return;
  try {
    await files.saveDocument(modified.value.path);
  } catch (error) {
    notifications.error(error instanceof Error ? error.message : "Failed to save file");
  }
}

onMounted(() => {
  if (!container.value || !original.value || !modified.value) return;
  monaco.editor.setTheme(theme.value);
  const originalModel = files[fileEditorModel](original.value, monaco);
  const modifiedModel = files[fileEditorModel](modified.value, monaco);
  diff = monaco.editor.createDiffEditor(container.value, {
    automaticLayout: true,
    ignoreTrimWhitespace: ignoreTrimWhitespace.value as boolean,
    originalEditable: false,
    originalAriaLabel: "Original editor content",
    modifiedAriaLabel: "Modified editor content",
    fontSize: 13,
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
});

watch(ignoreTrimWhitespace, (value) => diff?.updateOptions({ ignoreTrimWhitespace: value as boolean }));
watch(theme, (value) => monaco.editor.setTheme(value));

onBeforeUnmount(() => {
  unregisterEditor?.();
  diff?.setModel(null);
  diff?.dispose();
});
</script>

<template>
  <div ref="container" class="diff-editor-view" />
</template>

<style scoped>
.diff-editor-view {
  width: 100%;
  height: 100%;
  min-height: 0;
}
</style>
