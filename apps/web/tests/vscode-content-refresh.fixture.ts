import * as monaco from "monaco-editor";
import { RpcClientService } from "@harness/rpc";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { VscodeWindowCompatService } from "@harness/vscode-window-compat";
import { Uri } from "@harness/vscode-workspace-compat";
import { activeContributions } from "@harness/vscode-contributions/contribution-state";
import type { ExtensionContributions } from "@harness/vscode-contributions";
import { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";
import type { ClientContributions } from "../../../packages/vscode-ext-host/src/client-contributions.ts";
import type { WorkspaceExtensionHostClient } from "../../../packages/vscode-ext-host/src/client-session.ts";
import { ExtHostRpcContract } from "../../../packages/vscode-ext-host/src/rpc.ts";
import { VscodeConfigService } from "@harness/vscode-config";
import { appScope } from "./app-scope.ts";
import { resolveAppOsPath } from "./app-workspace.fixture.ts";


let vscodeConfig: VscodeConfigService | undefined;
function appConfig(): VscodeConfigService {
  const scope = appScope();
  return (vscodeConfig ??= scope.get(VscodeConfigService));
}

export async function openDocument(root: string, name: string) {
  const scope = appScope();
  appConfig().set("workbench.colorTheme", "Monokai");
  scope.get(UiWorkspaceManagerService).openFolder(await resolveAppOsPath(root));
  await scope.get(VscodeWindowCompatService).showTextDocument(Uri.file(`${root}/${name}`));
  monaco.languages.registerCompletionItemProvider("groovy", {
    provideCompletionItems: (_model, position) => ({
      suggestions: [
        {
          label: "foreign-provider",
          kind: monaco.languages.CompletionItemKind.Text,
          insertText: "foreign-provider",
          range: new monaco.Range(position.lineNumber, 1, position.lineNumber, position.column),
        },
      ],
    }),
  });
}

export function scan(directory: string) {
  const scope = appScope();
  return scope.run(() =>
    scope
      .get(RpcClientService)
      .use(ExtHostRpcContract)
      .scanExtensions({ extensionsDir: directory }),
  );
}

export function removeExtension(extensionId: string) {
  const scope = appScope();
  return scope.run(() =>
    scope.get(RpcClientService).use(ExtHostRpcContract).removeContentExtension({ extensionId }),
  );
}

function activeEditor() {
  return (
    monaco.editor.getEditors().find((editor) => editor.hasTextFocus()) ??
    monaco.editor.getEditors()[0]
  );
}

function clientInternals() {
  return appScope().get(ExtensionHostClientService) as unknown as {
    active: { value?: { client: WorkspaceExtensionHostClient } };
    contributions: ClientContributions;
  };
}

export function suggest(text: string) {
  const editor = activeEditor()!;
  editor.setValue(text);
  editor.setPosition({ lineNumber: 1, column: text.length + 1 });
  editor.focus();
  editor.trigger("refresh-test", "editor.action.triggerSuggest", {});
}

export function snapshot() {
  const editor = activeEditor();
  const model = editor?.getModel();
  const contributions = activeContributions.value as ExtensionContributions | undefined;
  const client = clientInternals();
  const host = client.active.value?.client;
  return {
    session: host?.isReady ? host.id : undefined,
    generation: client.contributions.generation,
    language: model?.getLanguageId(),
    text: model?.getValue(),
    tokens: model
      ? monaco.editor
          .tokenize(model.getValue(), model.getLanguageId())
          .flat()
          .map((token) => token.type)
      : [],
    theme: contributions?.themeName,
    background: document.documentElement.style.getPropertyValue("--vscode-editor-background"),
    removedExtensionDefault: appConfig().get("fixture.contentRemoval", false),
    grammar: contributions?.registeredGrammars.get("groovy"),
    snippets:
      contributions?.snippets
        .filter((snippet) => snippet.language === "groovy")
        .map((snippet) => snippet.name) ?? [],
    iconStyles: [...document.querySelectorAll("style")].filter(
      (style) =>
        style.textContent?.includes("vscode-contribution-") &&
        style.textContent?.includes("@font-face"),
    ).length,
  };
}

// Providing an identical descriptor keeps the current instance, so a replacement needs its own class.
class ReplacementClient extends ExtensionHostClientService {}

// App's setup injects the client, so the real one can only leave by yielding to a client without contributions.
class DetachedClient extends ExtensionHostClientService {
  override refreshContributions(): Promise<void> {
    return Promise.resolve();
  }
}

let disposedContributions: ClientContributions | undefined;
let replacementQueue: Promise<void> | undefined;

export function unregisterClient(replace = false) {
  const scope = appScope();
  disposedContributions = clientInternals().contributions;
  if (replace) {
    appConfig().set("workbench.colorTheme", "Monokai");
    scope.provide(ExtensionHostClientService, ReplacementClient);
    replacementQueue = clientInternals().contributions.queuedUpdate;
  } else scope.provide(ExtensionHostClientService, DetachedClient);
}

export function replacementQueued() {
  return clientInternals().contributions.queuedUpdate !== replacementQueue;
}

export async function disposedState(replace = false) {
  await disposedContributions?.queuedUpdate;
  if (replace) await clientInternals().contributions.queuedUpdate;
  return {
    active: activeContributions.value !== undefined,
    background: document.documentElement.style.getPropertyValue("--vscode-editor-background"),
    iconStyles: [...document.querySelectorAll("style")].filter(
      (style) =>
        style.textContent?.includes("vscode-contribution-") &&
        style.textContent?.includes("@font-face"),
    ).length,
  };
}
