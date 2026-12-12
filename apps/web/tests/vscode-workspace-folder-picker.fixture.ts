import { createMainThreadQuickPick } from "../../../packages/vscode-ext-host/src/main-thread/quick-pick.ts";
import { createMainThreadInputBox } from "../../../packages/vscode-ext-host/src/main-thread/input-box.ts";
import { Scope } from "@harness/di";
import { provideScope } from "@harness/ui-di";
import { QuickInputModal, UiQuickInputService } from "@harness/ui-quick-input";
import { createApp, h, onScopeDispose, shallowRef } from "vue";
import { WorkspaceExtensionHostClient } from "../../../packages/vscode-ext-host/src/client-session.ts";
import "../src/style.css";

const scope = Scope.createRoot();
scope.provide(UiQuickInputService);
const quickInput = scope.get(UiQuickInputService);
const unexpectedInput = () => { throw new Error("Unexpected live input event in quick-pick fixture"); };
const liveQuickPick = createMainThreadQuickPick(quickInput, unexpectedInput);
const liveInputBox = createMainThreadInputBox(quickInput, unexpectedInput);
scope.run(() => onScopeDispose(() => {
  liveQuickPick.dispose();
  liveInputBox.dispose();
}));
const client = Object.assign(Object.create(WorkspaceExtensionHostClient.prototype), {
  foregroundState: shallowRef(true),
  liveQuickPick,
  liveInputBox,
  fileDecorations: { handle: () => false },
  quickInput,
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
