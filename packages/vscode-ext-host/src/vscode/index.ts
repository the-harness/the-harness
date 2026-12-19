import type { ExtHostBridge } from "./bridge.ts";
import { createAuthenticationNamespace } from "./authentication.ts";
import { createCommandsNamespace, registerDiffCommand, registerOpenCommand } from "./commands.ts";
import { registerCodeLensCommand } from "./code-lens-command.ts";
import { createCommentsNamespace } from "./comments.ts";
import type { CommentsContributions } from "../comments-types.ts";
import { registerCodeActionCommand } from "./code-action-command.ts";
import { createChatNamespace } from "./chat.ts";
import { registerCompletionItemCommand } from "./completion-item-command.ts";
import { createDebugNamespace } from "./debug.ts";
import { registerDefinitionCommands } from "./definition-commands.ts";
import { registerDocumentHighlightCommand } from "./document-highlight-command.ts";
import { registerDocumentSymbolCommand } from "./document-symbol-command.ts";
import { registerSelectionRangeCommand } from "./selection-range-command.ts";
import { createEnvNamespace } from "./env.ts";
import { createExtensionsNamespace } from "./extensions.ts";
import { registerFoldingRangeCommand } from "./folding-range-command.ts";
import { registerFormattingCommands } from "./formatting-commands.ts";
import { registerHoverCommand } from "./hover-command.ts";
import { createInlineValuesApi } from "./inline-values.ts";
import { createLanguagesNamespace, Diagnostic, DiagnosticSeverity } from "./languages.ts";
import { registerInlayHintCommand } from "./inlay-hint-command.ts";
import { registerLinkCommand } from "./link-command.ts";
import { QuickInputButtons } from "./live-quick-pick.ts";
import { l10n } from "./localization.ts";
import { createLmNamespace } from "./lm.ts";
import { registerRenameCommands } from "./rename-commands.ts";
import { registerSemanticTokenCommands } from "./semantic-token-commands.ts";
import { createScmNamespace } from "./scm.ts";
import { registerSignatureHelpCommand } from "./signature-help-command.ts";
import { createNotebooksNamespace } from "./notebooks-namespace.ts";
import { createTasksNamespace, ShellExecution, Task } from "./tasks.ts";
import { createTestsNamespace } from "./tests.ts";
import { createTypeHierarchyApi } from "./type-hierarchy.ts";
import * as valueTypes from "./types.ts";
import { createWindowNamespace } from "./window.ts";
import { createWorkspaceNamespace } from "./workspace.ts";
import { createWorkspaceEncoding } from "./workspace-encoding.ts";
import { getTextDocuments } from "./document.ts";

export function createVscodeApi(bridge: ExtHostBridge) {
  const env = createEnvNamespace(bridge);
  const { workspace, setTextDocumentLanguage } = createWorkspaceNamespace(bridge);
  registerCompletionItemCommand(bridge, workspace.openTextDocument);
  registerSelectionRangeCommand(bridge, workspace.openTextDocument);
  registerFoldingRangeCommand(bridge, workspace.openTextDocument);
  const window = createWindowNamespace(bridge, env, workspace);
  registerHoverCommand(bridge, workspace.openTextDocument);
  registerOpenCommand(bridge, window.showTextDocument);
  registerDiffCommand(bridge, workspace.openTextDocument);
  registerCodeActionCommand(bridge, workspace.openTextDocument);
  registerDefinitionCommands(bridge, workspace.openTextDocument);
  registerDocumentSymbolCommand(bridge, workspace.openTextDocument);
  registerDocumentHighlightCommand(bridge, workspace.openTextDocument);
  registerFormattingCommands(bridge, workspace.openTextDocument);
  const lm = createLmNamespace(bridge);
  registerSemanticTokenCommands(bridge, workspace.openTextDocument);
  const extensions = createExtensionsNamespace(bridge);
  const languages = Object.assign(
    createLanguagesNamespace(bridge, workspace, {
      getActiveDocument: () => window.activeTextEditor?.document,
      onDidChangeActiveEditor: window.onDidChangeActiveTextEditor,
    }),
    { setTextDocumentLanguage },
  );
  registerSignatureHelpCommand(bridge, workspace.openTextDocument);
  registerInlayHintCommand(bridge, workspace.openTextDocument);
  const commands = createCommandsNamespace(bridge, () => window.activeTextEditor);
  registerCodeLensCommand(bridge, workspace.openTextDocument);
  registerLinkCommand(bridge, workspace.openTextDocument);
  registerRenameCommands(bridge, workspace.openTextDocument);
  return {
    ...valueTypes,
    QuickInputButtons,
    version: "1.146.0",
    Diagnostic,
    DiagnosticSeverity,
    ShellExecution,
    Task,
    authentication: createAuthenticationNamespace(bridge),
    commands,
    comments: createCommentsNamespace(
      bridge,
      () =>
        extensions.all.find((extension) => extension.extensionPath === bridge.getExtensionPath?.())
          ?.packageJSON.contributes as CommentsContributions | undefined,
    ),
    chat: createChatNamespace(bridge, window),
    debug: createDebugNamespace(bridge),
    env,
    extensions,
    languages: {
      ...languages,
      ...createInlineValuesApi(bridge, workspace.openTextDocument, languages.match),
      ...createTypeHierarchyApi(bridge, workspace.openTextDocument, languages.match),
    },
    lm,
    l10n,
    notebooks: createNotebooksNamespace(),
    scm: createScmNamespace(bridge, commands.executeCommand),
    tasks: createTasksNamespace(bridge, window.showQuickPick, languages),
    tests: createTestsNamespace(),
    window,
    workspace: Object.assign(
      workspace,
      createWorkspaceEncoding(
        workspace.getConfiguration,
        () => (workspace.workspaceFolders ?? []).map((folder) => folder.uri),
        (uri) => getTextDocuments(bridge).get(uri.toString())?.languageId,
      ),
    ),
  };
}
