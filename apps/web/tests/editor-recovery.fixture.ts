import * as monaco from "monaco-editor";
import { effectScope, watch } from "vue";
import { UiConfigService } from "@harness/config/ui";
import { EditorOptionsField, UiEditorService, openDiffEditorTab, openFileEditorTab } from "@harness/ui-editor";
import { UiTabsService } from "@harness/ui-tabs";
import { UiGatewayService } from "@harness/gateway/ui";
import { UiSessionDigestService } from "@harness/session-digest/ui";
import { UiSessionManagerService } from "@harness/session-manager/ui";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { VscodeWindowCompatService } from "@harness/vscode-window-compat";
import { Uri, Range } from "@harness/vscode-workspace-compat";
import { appScope } from "./app-scope.ts";
import { resolveAppOsPath, toAppOsPathSync } from "./app-workspace.fixture.ts";
import { createTestSession } from "./local-session-catalog.ts";

// Wait for initial gateway catalog + workspace/session state-sync and auto-activation (Scratch or
// primary session) so legacy opens resolve the real local harnessId and a delayed activeWorkspaceId
// transition does not call replaceLayout and close the opened tab.
async function waitForWorkspaceBootstrap(scope: ReturnType<typeof appScope>): Promise<void> {
  const gateway = scope.get(UiGatewayService);
  const workspace = scope.get(UiWorkspaceManagerService);
  const sessions = scope.get(UiSessionManagerService);
  const digests = scope.get(UiSessionDigestService);
  let sawEmptyWorkspaces = false;
  const isSettled = (): boolean => {
    const defaultId = gateway.defaultHarnessId.value;
    if (!defaultId) return false;
    const localMeta = gateway.harnesses.value.find((item) => item.harnessId === defaultId);
    if (localMeta?.kind === "local" && localMeta.status !== "connected" && localMeta.status !== "error") {
      return false;
    }
    if (!workspace.synced.value || !sessions.synced.value) return false;
    if (workspace.workspaces.value.length === 0) {
      sawEmptyWorkspaces = true;
      return false;
    }
    if (workspace.getWorkspace(workspace.activeWorkspaceId.value)) return true;
    if (sawEmptyWorkspaces) return false;
    const activeSession =
      sessions.sessions.value.find((item) => item.id === sessions.activeId.value) ??
      sessions.sessions.value[0];
    return !(activeSession && workspace.getWorkspace(digests.workspaceId(activeSession.id)));
  };
  if (isSettled()) return;
  await new Promise<void>((resolve) => {
    let done = false;
    let stop: (() => void) | undefined;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      stop?.();
      resolve();
    };
    const timer = setTimeout(finish, 5_000);
    stop = watch(isSettled, (ready) => {
      if (ready) finish();
    }, { immediate: true });
    if (done) stop();
  });
}

export function configure(options: Record<string, unknown>) {
  const layer = new Map<string, unknown>([[EditorOptionsField.name, options]]);
  effectScope().run(() => appScope().get(UiConfigService).useLayer("session", layer));
}

export async function open(root: string, kind = "diff"): Promise<void> {
  const scope = appScope();
  const rootPath = await resolveAppOsPath(root);
  if (kind === "file") {
    await waitForWorkspaceBootstrap(scope);
    await openFileEditorTab(scope.get(UiTabsService), scope.get(UiEditorService), {
      path: rootPath.join("after.txt"),
      preview: false,
    });
    return;
  }
  if (kind === "compat") {
    const workspace = scope.get(UiWorkspaceManagerService).createWorkspace({ folders: [rootPath] });
    createTestSession(scope, workspace.id);
    await scope.get(VscodeWindowCompatService).showDiff(
      Uri.file(`${root}/before.txt`),
      Uri.file(`${root}/after.txt`),
      "Review changes",
      { selection: new Range(1, 0, 1, 6) },
    );
    return;
  }
  await waitForWorkspaceBootstrap(scope);
  return openDiffEditorTab(scope.get(UiTabsService), scope.get(UiEditorService), {
    original: { path: rootPath.join("before.txt") },
    modified: { path: rootPath.join("after.txt") },
    preview: false,
  });
}

export function reload(root: string) {
  void appScope().get(UiEditorService).reloadDocument(toAppOsPathSync(`${root}/after.txt`));
}

export async function ready() {
  const diff = monaco.editor.getDiffEditors()[0] as (monaco.editor.IDiffEditor & { waitForDiff(): Promise<void> }) | undefined;
  await diff?.waitForDiff();
}

export async function preparePreservedDiff(root: string) {
  const scope = appScope();
  const workspace = scope
    .get(UiWorkspaceManagerService)
    .createWorkspace({ folders: [await resolveAppOsPath(root)] });
  createTestSession(scope, workspace.id);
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
  const doc = files.getDocument(toAppOsPathSync(`${root}/after.txt`));
  const editor = monaco.editor.getDiffEditors()[0]?.getModifiedEditor() ??
    monaco.editor.getEditors().find((editor) => editor.getModel()?.getValue() === doc?.content);
  return {
    text: doc?.content,
    loading: doc?.loading,
    externalChanged: doc?.externalChanged,
    externalDeleted: doc?.externalDeleted,
    fontSize: editor?.getOption(monaco.editor.EditorOption.fontSize),
    wrapping: editor?.getOption(monaco.editor.EditorOption.wrappingInfo).isViewportWrapping,
    readOnly: editor?.getOption(monaco.editor.EditorOption.readOnly),
    focused: editor?.hasTextFocus(),
    selected: editor?.getModel()?.getValueInRange(editor.getSelection()!),
  };
}
