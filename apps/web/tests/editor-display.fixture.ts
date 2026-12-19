import * as monaco from "monaco-editor";
import { effectScope } from "vue";
import { Config, UiConfigService } from "@harness/ui-config";
import { DiffEditorOptionsField, EditorOptionsField, UiEditorService, openDiffEditorTab, openFileEditorTab } from "@harness/ui-editor";
import { UiTabsService } from "@harness/ui-tabs";
import { UiThemeService } from "@harness/ui-theme";
import { appScope } from "./app-scope.ts";
import { resolveAppOsPath } from "./app-workspace.fixture.ts";

const layer = new Config();
let mounted = false;
export async function open(root: string, diff = false) {
  const scope = appScope();
  if (!mounted) {
    effectScope().run(() => scope.get(UiConfigService).useLayer(layer));
    mounted = true;
  }
  const rootPath = await resolveAppOsPath(root);
  if (diff) await openDiffEditorTab(scope.get(UiTabsService), scope.get(UiEditorService), {
    original: { path: rootPath.join("before.txt") },
    modified: { path: rootPath.join("after.txt") },
  });
  else await openFileEditorTab(scope.get(UiTabsService), scope.get(UiEditorService), {
    path: rootPath.join("after.txt"), preview: false,
  });
}
export function theme() {
  monaco.editor.defineTheme("fixture-forest", {
    base: "vs-dark", inherit: true, rules: [], colors: { "editor.background": "#123b24" },
  });
  appScope().get(UiThemeService).setName("fixture-forest");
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
