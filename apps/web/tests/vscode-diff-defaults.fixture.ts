import * as monaco from "monaco-editor";
import { UiCommandsService } from "@harness/ui-commands";
import { UiEditorService } from "@harness/ui-editor";
import { UiTabsService } from "@harness/ui-tabs";
import { createTestSession } from "./local-session-catalog.ts";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { RpcClientService } from "@harness/rpc";
import { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";
import { ExtHostRpcContract } from "../../../packages/vscode-ext-host/src/rpc.ts";
import { VscodeWindowCompatService } from "@harness/vscode-window-compat";

import { appScope } from "./app-scope.ts";
import { resolveAppOsPath, toAppOsPathSync } from "./app-workspace.fixture.ts";
import { VscodeConfigService } from "@harness/vscode-config";

export async function load(directory: string, root: string) {
  const scope = appScope();
  await scope.run(() => scope.get(RpcClientService).use(ExtHostRpcContract).scanExtensions({ extensionsDir: directory }));
  const workspace = scope
    .get(UiWorkspaceManagerService)
    .createWorkspace({ folders: [await resolveAppOsPath(root)] });
  createTestSession(scope, workspace.id);
  await scope.get(ExtensionHostClientService).refreshContributions();
}

export function ready() {
  return appScope().get(UiCommandsService).has("audit.diff");
}

export function open(original: string, modified: string) {
  return appScope().get(UiCommandsService).execute("audit.diff", original, modified);
}

export async function snapshot(path: string) {
  const scope = appScope();
  const document = scope.get(UiEditorService).getDocument(toAppOsPathSync(path));
  const diff = monaco.editor.getDiffEditors().find((diff) =>
    diff.getContainerDomNode().checkVisibility(),
  );
  await (diff as (monaco.editor.IDiffEditor & { waitForDiff(): Promise<void> }) | undefined)?.waitForDiff();
  const model = diff?.getModel();
  return {
    language: model?.modified.getLanguageId(),
    changes: diff?.getLineChanges(),
    text: model?.modified.getValue(),
    dirty: document && scope.get(UiEditorService).isDirty(document.path),
    tab: [...scope.get(UiTabsService).tabs.values()].find((tab) =>
      tab.descriptor.key.startsWith("diff:"),
    )?.title,
    models: monaco.editor.getModels().length,
    documents: [...scope.get(UiEditorService).documents.values()].map((doc) => doc.displayPath),
  };
}

export function override(language: string, value?: boolean) {
  appScope().get(VscodeConfigService).set(`[${language}]`,
    value === undefined ? undefined : { "diffEditor.ignoreTrimWhitespace": value },
  );
}

export async function close() {
  await settleHighlighting();
  const scope = appScope();
  const tabs = [...scope.get(UiTabsService).tabs.values()]
    .filter((tab) => tab.descriptor.key.startsWith("diff:"));
  return scope.get(VscodeWindowCompatService).closeTabs(tabs.map((tab) => tab.tabId));
}

export async function openFile(path: string) {
  return appScope().get(UiCommandsService).execute("audit.showFile", path);
}

export function selectFile() {
  return appScope().get(UiCommandsService).execute("audit.selectFile");
}

export function selectDiff() {
  return appScope().get(UiCommandsService).execute("audit.selectDiff");
}

export function editClosedFile() {
  return appScope().get(UiCommandsService).execute("audit.editClosedFile");
}

export function renameFile(original: string, renamed: string) {
  return appScope().get(UiCommandsService).execute("audit.renameFile", original, renamed);
}

export function staleFile() {
  return appScope().get(UiCommandsService).execute("audit.staleFile");
}

export function editStaleFile() {
  return appScope().get(UiCommandsService).execute("audit.editStaleFile");
}

export function selectStaleFile() {
  return appScope().get(UiCommandsService).execute("audit.selectStaleFile");
}

export function workerEditors() {
  return appScope().get(UiCommandsService).execute("audit.editors");
}

export function views(path: string) {
  const scope = appScope();
  const content = scope.get(UiEditorService).getDocument(toAppOsPathSync(path))?.content;
  const editors = monaco.editor.getEditors().filter((editor) => editor.getModel()?.getValue() === content);
  const snapshot = (editor?: monaco.editor.ICodeEditor) => ({
    id: editor?.getId(),
    text: editor?.getModel()?.getValue(),
    visible: editor?.getContainerDomNode().checkVisibility(),
    focused: editor?.hasTextFocus(),
    selected: editor?.getModel()?.getValueInRange(editor.getSelection()!),
  });
  const compat = scope.get(VscodeWindowCompatService);
  const describe = (editor: typeof compat.activeTextEditor.value) => editor && ({
    path: editor.document.fileName,
    selected: editor.document.getText(editor.selection),
  });
  return {
    file: snapshot(editors.find((editor) => !editor.getOption(monaco.editor.EditorOption.inDiffEditor))),
    diff: snapshot(editors.find((editor) => editor.getOption(monaco.editor.EditorOption.inDiffEditor))),
    active: describe(compat.activeTextEditor.value),
    visible: compat.visibleTextEditors.value.map(describe),
  };
}

export async function closeFile(path?: string) {
  await settleHighlighting();
  const scope = appScope();
  const tabs = [...scope.get(UiTabsService).tabs.values()]
    .filter((tab) => tab.descriptor.key.startsWith("file:") &&
      (!path || tab.title.replace(/^● /, "") === path.split("/").at(-1)));
  return scope.get(VscodeWindowCompatService).closeTabs(tabs.map((tab) => tab.tabId));
}

function settleHighlighting() {
  // Monaco 0.52.2 leaves its 50 ms word-highlight delay uncaught when an editor is disposed mid-delay.
  return new Promise((resolve) => setTimeout(resolve, 60));
}
