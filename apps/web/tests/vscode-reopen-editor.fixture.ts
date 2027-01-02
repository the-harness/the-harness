import * as monaco from "monaco-editor";
import { FsService } from "@harness/fs";
import { UiGatewayService } from "@harness/gateway/ui";
import { UiEditorService, openFileEditorTab } from "@harness/ui-editor";
import { UiTabsService } from "@harness/ui-tabs";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { VscodeConfigService } from "@harness/vscode-config";
import { VscodeWindowCompatService } from "@harness/vscode-window-compat";
import { Range, Uri, VscodeWorkspaceCompatService } from "@harness/vscode-workspace-compat";
import { createMainThreadWorkspace } from "../../../packages/vscode-ext-host/src/main-thread/workspace.ts";
import { appScope } from "./app-scope.ts";
import { resolveAppOsPath } from "./app-workspace.fixture.ts";

export async function renameFromExtensionHost(
  root: string,
  source: string,
  target: string,
  foreground: boolean,
): Promise<void> {
  const scope = appScope();
  const workspace = scope.get(UiWorkspaceManagerService);
  const compat = scope.get(VscodeWorkspaceCompatService);
  const rootOsPath = await resolveAppOsPath(root);
  const handle = createMainThreadWorkspace(
    {
      activeRoots: { value: [rootOsPath] },
      fs: scope.get(FsService),
      defaultHarnessId: () => scope.getOptional(UiGatewayService)?.defaultHarnessId.value,
      getRoot: (path) => workspace.getRoot(path),
      renamePath: (from, to) => compat.renamePath(from, to),
    },
    scope.get(VscodeConfigService),
    foreground ? compat : undefined,
  );
  await handle("workspace.rename", [Uri.file(source).toJSON(), Uri.file(target).toJSON()]);
}

export async function preview(root: string, name: string): Promise<void> {
  const scope = appScope();
  const rootOsPath = await resolveAppOsPath(root);
  scope.get(UiWorkspaceManagerService).openFolder(rootOsPath);
  await openFileEditorTab(scope.get(UiTabsService), scope.get(UiEditorService), {
    path: rootOsPath.join(name),
    preview: true,
  });
}

export async function show(
  root: string,
  name: string,
  selection?: [number, number, number, number],
  preserveFocus = false,
) {
  const scope = appScope();
  const rootOsPath = await resolveAppOsPath(root);
  scope.get(UiWorkspaceManagerService).openFolder(rootOsPath);
  await scope.get(VscodeWindowCompatService).showTextDocument(Uri.file(`${root}/${name}`), {
    preview: false,
    preserveFocus,
    selection: selection ? new Range(...selection) : undefined,
  });
}

export function snapshot() {
  const scope = appScope();
  const active = scope.get(VscodeWindowCompatService).activeTextEditor.value;
  const tabs = scope.get(UiTabsService);
  const selected = tabs.groups.value.flatMap((group) => {
    const tab = group.activeTabId ? tabs.get(group.activeTabId) : undefined;
    return tab ? [tab.descriptor.defaultTitle] : [];
  });
  const target = monaco.editor
    .getEditors()
    .find((editor) => editor.getModel()?.getValue().includes("reopenedTarget"));
  const selection = target?.getSelection();
  const editor = scope.get(UiEditorService);
  const previewKey = editor.previewPath.value;
  return {
    activePath: active?.document.fileName,
    previewPath: previewKey ? (editor.documents.get(previewKey)?.displayPath ?? previewKey) : null,
    selected,
    target: {
      selectedText: target?.getModel()?.getValueInRange(selection!),
      visibleRanges:
        target
          ?.getVisibleRanges()
          .map((range) => ({ start: range.startLineNumber - 1, end: range.endLineNumber - 1 })) ??
        [],
      focused: target?.hasTextFocus(),
    },
  };
}
