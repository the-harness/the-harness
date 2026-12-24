import * as monaco from "monaco-editor";
import { RpcClientService } from "@harness/rpc";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { VscodeWindowCompatService } from "@harness/vscode-window-compat";
import { Uri } from "@harness/vscode-workspace-compat";
import { activeContributions } from "@harness/vscode-contributions/contribution-state";
import type { ExtensionContributions } from "@harness/vscode-contributions";
import { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";
import { ExtHostRpcContract } from "../../../packages/vscode-ext-host/src/rpc.ts";
import { VscodeConfigService } from "@harness/vscode-config";
import { appScope } from "./app-scope.ts";
import { addRootWhenSynced, resolveAppOsPath } from "./app-workspace.fixture.ts";


let vscodeConfig: VscodeConfigService | undefined;
function appConfig(): VscodeConfigService {
  const scope = appScope();
  return (vscodeConfig ??= scope.get(VscodeConfigService));
}

export async function openWorkspace(root: string) {
  await addRootWhenSynced(root);
}

export async function prepareContributions(extensionsDir: string, root: string) {
  const scope = appScope();
  const rpc = scope.run(() => scope.get(RpcClientService).use(ExtHostRpcContract));
  await rpc.scanExtensions({ extensionsDir });
  await scope.get(ExtensionHostClientService).refreshContributions();
  await addRootWhenSynced(root);
  const contributions = activeContributions.value as ExtensionContributions;
  return {
    issues: contributions.issues,
    grammars: Object.fromEntries(contributions.registeredGrammars),
  };
}

export async function refreshContributions() {
  await appScope().get(ExtensionHostClientService).refreshContributions();
}

export async function openDocument(path: string) {
  await appScope().get(VscodeWindowCompatService).showTextDocument(Uri.file(path));
}

function activeEditor() {
  const editors = monaco.editor.getEditors();
  const editor =
    editors.find((editor) => editor.hasTextFocus()) ??
    editors.find((editor) => editor.getDomNode()?.checkVisibility());
  if (!editor?.getModel()) throw new Error("No focused FileEditorView");
  return editor;
}

export function position(lineNumber: number, column: number) {
  activeEditor().setPosition({ lineNumber, column });
}

export function setTypeScriptTokenizationLineLimit(limit?: number) {
  appConfig().set(
    "[typescript]",
    limit === undefined ? undefined : { "editor.maxTokenizationLineLength": limit },
  );
}

export function editorState(lineNumber = 1, column = 1) {
  const editor = activeEditor();
  const model = editor.getModel()!;
  (model as any).tokenization.forceTokenization(model.getLineCount());
  return {
    language: model.getLanguageId(),
    embeddedLanguage: (
      model as monaco.editor.ITextModel & {
        getLanguageIdAtPosition(lineNumber: number, column: number): string;
      }
    ).getLanguageIdAtPosition(lineNumber, column),
    text: model.getValue(),
    lineTokenCount: (model as any).tokenization.getLineTokens(lineNumber).getCount() as number,
    selectedText: model.getValueInRange(editor.getSelection()!),
    position: editor.getPosition(),
    scopes: monaco.editor
      .tokenize(model.getValue(), model.getLanguageId())
      .flat()
      .map((token) => token.type),
  };
}

export function tokenizationLineState() {
  const editor = activeEditor();
  const model = editor.getModel()!;
  const tokenization = (model as any).tokenization;
  tokenization.forceTokenization(model.getLineCount());
  return {
    language: model.getLanguageId(),
    configuredLimit: appConfig().get<number>(
      "editor.maxTokenizationLineLength",
      20_000,
      model.getLanguageId(),
    ),
    lines: Array.from({ length: model.getLineCount() }, (_, index) => {
      const lineNumber = index + 1;
      const tokens = tokenization.getLineTokens(lineNumber);
      return {
        lineNumber,
        length: model.getLineLength(lineNumber),
        tokenCount: tokens.getCount() as number,
        foregrounds: Array.from({ length: tokens.getCount() }, (_, index) => tokens.getForeground(index) as number),
      };
    }),
  };
}

export async function openWorkspaceFolder(root: string) {
  return appScope().get(UiWorkspaceManagerService).openFolder(await resolveAppOsPath(root));
}

export async function formatActiveJson() {
  const editor = activeEditor();
  await monaco.languages.json.getWorker();
  await editor.getAction("editor.action.formatDocument")!.run();
  editor.focus();
}
