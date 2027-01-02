import * as monaco from "monaco-editor";
import { effectScope, type EffectScope } from "vue";
import { UiCommandsService } from "@harness/ui-commands";
import { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";
import type { WorkspaceExtensionHostClient } from "../../../packages/vscode-ext-host/src/client-session.ts";
import { appScope } from "./app-scope.ts";

let provider: monaco.IDisposable | undefined;
let command: monaco.IDisposable | undefined;
let scope: EffectScope | undefined;
let requests = 0;
let applied = 0;

function editor() {
  const active = monaco.editor.getEditors().find((editor) => editor.hasTextFocus()) ??
    monaco.editor.getEditors().find((editor) => editor.getDomNode()?.checkVisibility());
  if (!active?.getModel()) throw new Error("No active normal file editor");
  return active;
}

export function hostReady(root: string) {
  const client = appScope().get(ExtensionHostClientService) as unknown as {
    active: { value?: { client: WorkspaceExtensionHostClient } };
  };
  const host = client.active.value?.client;
  return !!host?.isReady && host.topLevel.length === 1 && host.topLevel[0]?.path === root;
}

export function registerProvider() {
  provider?.dispose();
  provider = monaco.languages.registerCodeActionProvider(
    { scheme: "harness-editor", pattern: "**/eligible.txt" },
    {
      provideCodeActions() {
        requests++;
        return {
          actions: [{
            title: "Portable native action", kind: "quickfix.portable",
            command: { id: "portable.replace", title: "Apply portable action" },
          }],
          dispose() {},
        };
      },
    },
    { providedCodeActionKinds: ["quickfix.portable"] },
  );
}

export function install() {
  command = monaco.editor.registerCommand("portable.replace", () => {
    const active = editor();
    applied++;
    active.executeEdits("portable-action", [{ range: active.getModel()!.getFullModelRange(), text: "action applied\n" }]);
  });
  scope = effectScope();
  scope.run(() => appScope().get(UiCommandsService).useCommand("portable.showActions", () =>
    editor().getAction("editor.action.quickFix")!.run(),
  ));
  registerProvider();
}

export function removeProvider() {
  provider?.dispose();
  provider = undefined;
}

export function snapshot() {
  return {
    text: editor().getModel()!.getValue(),
    model: editor().getModel()!.uri.path,
    enabled: appScope().get(ExtensionHostClientService).getContext("portable.enabled"),
    kinds: appScope().get(ExtensionHostClientService).getContext("supportedCodeAction"),
    requests, applied,
  };
}

export function dispose() {
  removeProvider();
  command?.dispose();
  scope?.stop();
}
