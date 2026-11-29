import { createRootScope } from "@harness/di";
import { provideScope } from "@harness/ui-di";
import { QuickInputModal, UiQuickInputService } from "@harness/ui-quick-input";
import { createApp, h, shallowRef } from "vue";
import { WorkspaceExtensionHostClient } from "../../../packages/vscode-ext-host/src/client-session.ts";
import "../src/style.css";

const scope = createRootScope();
scope.provide(UiQuickInputService);
const client = Object.assign(Object.create(WorkspaceExtensionHostClient.prototype), {
  foregroundState: shallowRef(true),
  fileDecorations: { handle: () => false },
  quickInput: scope.get(UiQuickInputService),
}) as { handleMainCall(session: string, method: string, args: unknown[]): Promise<unknown> };

const container = document.createElement("div");
document.body.append(container);
createApp({
  setup() {
    provideScope(scope);
    return () => [h("button", "Editor control"), h(QuickInputModal)];
  },
}).mount(container);

export function dispatchFolderPicker(session: string, method: string, args: unknown[]) {
  return client.handleMainCall(session, method, args);
}
