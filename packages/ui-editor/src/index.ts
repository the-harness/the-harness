/// <reference path="./monaco-env.d.ts" />
export { ensureMonacoWorkers } from "./monaco-environment.ts";
export {
  EditorLanguageSettingsField,
  EditorOptionsField,
  FilesEolField,
  DiffEditorOptionsField,
  type EditorLanguageSettings,
} from "./config.ts";
export {
  MAX_EDITABLE_BYTES,
  UntitledFsPath,
  type EditorDocument,
  type LanguageResolver,
  type EditorMountHook,
  type DiffEditorMountHook,
  type DiffEditorMountSource,
  type ModelEditListener,
  type EditorSaveParticipant,
  type FileOpener,
  type PathInScopePredicate,
} from "./types.ts";
export { UiEditorService } from "./service.ts";
export {
  FileEditorView,
  DiffEditorView,
  useEditorGatewaySync,
  useEditorTabRenderers,
} from "./setup.ts";
export { useEditorQuickAccess } from "./quickAccess.ts";
export { fileEditorModel } from "./file-model.ts";
export { inferLanguage } from "./language.ts";
export {
  FileEditorTabDescriptor,
  DiffEditorTabDescriptor,
  openFileEditorTab,
  openDiffEditorTab,
  bindFileEditorTab,
  type OpenFileEditorTabInput,
  type OpenDiffEditorTabSide,
  type OpenDiffEditorTabInput,
} from "./tabs/FileEditorTab.ts";
