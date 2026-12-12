import * as monaco from "monaco-editor";
import { effectScope } from "vue";
import { Config, UiConfigService } from "@harness/ui-config";
import { DiffEditorOptionsField, EditorOptionsField, UiEditorService, openDiffEditorTab, openFileEditorTab } from "@harness/ui-editor";
import { UiTabsService, UiWorkbenchService } from "@harness/ui-workbench";
import { appScope } from "./app-scope.ts";

const layer = new Config();
let mounted = false;
export async function open(root: string, diff = false) {
  const scope = appScope();
  if (!mounted) {
    effectScope().run(() => scope.get(UiConfigService).useLayer(layer));
    mounted = true;
  }
  if (diff) await openDiffEditorTab(scope.get(UiTabsService), scope.get(UiEditorService), {
    original: { root, relativePath: "before.txt" },
    modified: { root, relativePath: "after.txt" },
  });
  else await openFileEditorTab(scope.get(UiTabsService), scope.get(UiEditorService), {
    root, relativePath: "after.txt", preview: false,
  });
}
export function theme() {
  monaco.editor.defineTheme("fixture-forest", {
    base: "vs-dark", inherit: true, rules: [], colors: { "editor.background": "#123b24" },
  });
  appScope().get(UiWorkbenchService).setThemeName("fixture-forest");
}
export function options(value: Record<string, unknown>) {
  layer.set(DiffEditorOptionsField, { ...value, originalEditable: true, automaticLayout: false });
}

export function state() {
  const diff = monaco.editor.getDiffEditors()[0]!;
  return {
    originalReadOnly: diff.getOriginalEditor().getOption(monaco.editor.EditorOption.readOnly),
    inline: diff.getOriginalEditor().getContainerDomNode().getBoundingClientRect().width,
    wrapping: diff.getModifiedEditor().getOption(monaco.editor.EditorOption.wrappingInfo).isViewportWrapping,
  };
}

export function fileOptions(value: Record<string, unknown>) {
  layer.set(EditorOptionsField, value);
}
export function fileState() {
  const editor = monaco.editor.getEditors().find((editor) => editor.getModel()?.uri.path.endsWith("/after.txt"))!;
  return {
    fontSize: editor.getOption(monaco.editor.EditorOption.fontSize),
    lineNumbers: editor.getOption(monaco.editor.EditorOption.lineNumbers).renderType,
    minimap: editor.getOption(monaco.editor.EditorOption.minimap).enabled,
  };
}
