import * as monaco from "monaco-editor";
import { effectScope } from "vue";
import { Config, UiConfigService } from "@harness/ui-config";
import { EditorOptionsField, UiEditorService, openDiffEditorTab, openFileEditorTab } from "@harness/ui-editor";
import { UiTabsService } from "@harness/ui-workbench";
import { UiSessionsService } from "@harness/ui-sessions";
import { UiWorkspaceService } from "@harness/ui-workspace";
import { VscodeWindowCompatService } from "@harness/vscode-window-compat";
import { Uri, Range } from "@harness/vscode-workspace-compat";
import { appScope } from "./app-scope.ts";

export function configure(options: Record<string, unknown>) {
  const layer = new Config();
  layer.set(EditorOptionsField, options);
  effectScope().run(() => appScope().get(UiConfigService).useLayer(layer));
}

export async function open(root: string, kind = "diff") {
  const scope = appScope();
  if (kind === "file") return openFileEditorTab(scope.get(UiTabsService), scope.get(UiEditorService), {
    root, relativePath: "after.txt", preview: false,
  });
  if (kind === "compat") {
    const workspace = scope.get(UiWorkspaceService).createWorkspace({ folders: [root] });
    scope.get(UiSessionsService).newSession(workspace.id);
    return scope.get(VscodeWindowCompatService).showDiff(
      Uri.file(`${root}/before.txt`), Uri.file(`${root}/after.txt`), "Review changes",
      { selection: new Range(1, 0, 1, 6) },
    );
  }
  return openDiffEditorTab(scope.get(UiTabsService), scope.get(UiEditorService), {
    original: { root, relativePath: "before.txt" },
    modified: { root, relativePath: "after.txt" },
    preview: false,
  });
}

export function reload(root: string) {
  void appScope().get(UiEditorService).reloadDocument(`${root}/after.txt`);
}

export async function ready() {
  const diff = monaco.editor.getDiffEditors()[0] as (monaco.editor.IDiffEditor & { waitForDiff(): Promise<void> }) | undefined;
  await diff?.waitForDiff();
}

export async function preparePreservedDiff(root: string) {
  const scope = appScope();
  const workspace = scope.get(UiWorkspaceService).createWorkspace({ folders: [root] });
  scope.get(UiSessionsService).newSession(workspace.id);
  await scope.get(VscodeWindowCompatService).showTextDocument(Uri.file(`${root}/after.txt`), { preview: false });
}

export async function preservedDiff(root: string) {
  const focused = document.activeElement;
  await appScope().get(VscodeWindowCompatService).showDiff(
    Uri.file(`${root}/before.txt`), Uri.file(`${root}/after.txt`), "Background comparison",
    { preserveFocus: true, selection: new Range(1, 0, 1, 6) },
  );
  return document.activeElement === focused;
}

export function state(root: string) {
  const files = appScope().get(UiEditorService);
  const editor = monaco.editor.getDiffEditors()[0]?.getModifiedEditor() ??
    monaco.editor.getEditors().find((editor) => editor.getModel()?.getValue() === files.getDocument(`${root}/after.txt`)?.content);
  return {
    text: files.getDocument(`${root}/after.txt`)?.content,
    loading: files.getDocument(`${root}/after.txt`)?.loading,
    externalChanged: files.getDocument(`${root}/after.txt`)?.externalChanged,
    externalDeleted: files.getDocument(`${root}/after.txt`)?.externalDeleted,
    fontSize: editor?.getOption(monaco.editor.EditorOption.fontSize),
    wrapping: editor?.getOption(monaco.editor.EditorOption.wrappingInfo).isViewportWrapping,
    readOnly: editor?.getOption(monaco.editor.EditorOption.readOnly),
    focused: editor?.hasTextFocus(),
    selected: editor?.getModel()?.getValueInRange(editor.getSelection()!),
  };
}
