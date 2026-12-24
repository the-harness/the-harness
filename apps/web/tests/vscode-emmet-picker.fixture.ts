import { UiEditorService } from '@harness/ui-editor';
import { UiTabsService } from '@harness/ui-tabs';
import { ExtensionHostClientService } from '../../../packages/vscode-ext-host/src/client.ts';
import { VscodeWindowCompatService } from '@harness/vscode-window-compat';
import { Selection, Uri } from '../../../packages/vscode-types/src/index.ts';
import { UiWorkspaceManagerService } from '@harness/ui-workspace';
import { appScope } from './app-scope.ts';
import { resolveAppOsPath } from './app-workspace.fixture.ts';

export async function open(root: string, name: string, offsets: number[]) {
  const scope = appScope();
  scope.get(UiWorkspaceManagerService).openFolder(await resolveAppOsPath(root));
  const editor = await scope.get(VscodeWindowCompatService).showTextDocument(Uri.file(`${root}/${name}`));
  editor.selection = new Selection(editor.document.positionAt(offsets[0]!), editor.document.positionAt(offsets[1] ?? offsets[0]!));
}
export async function execute(id: string, args: unknown[] = []) {
  return appScope().get(ExtensionHostClientService).executeCommand(id, ...args);
}
export function observe() {
  const editor = appScope().get(VscodeWindowCompatService).activeTextEditor.value!;
  return { text: editor.document.getText(), selections: editor.selections.map(s => [editor.document.offsetAt(s.anchor), editor.document.offsetAt(s.active)]) };
}

export function setReadonly(value: boolean) {
 const scope = appScope();
 const id = scope.get(UiTabsService).groups.value.find(group => group.isActive)?.activeTabId;
 if (!id) throw new Error('No active tab');
 const editor = scope.get(UiEditorService).getEditorView(id);
 if (!editor) throw new Error('No mounted active editor');
 editor.updateOptions({readOnly:value});
}
