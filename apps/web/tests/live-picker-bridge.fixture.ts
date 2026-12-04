import { createRootScope } from "@harness/di";
import { provideScope } from "@harness/ui-di";
import { QuickInputModal, UiQuickInputService } from "@harness/ui-quick-input";
import { ThemeIcon } from "../../../packages/vscode-types/src/index.ts";
import { createApp, h, nextTick } from "vue";
import { createMainThreadQuickPick } from "../../../packages/vscode-ext-host/src/main-thread/quick-pick.ts";
import { createMainThreadInputBox } from "../../../packages/vscode-ext-host/src/main-thread/input-box.ts";
import { createLiveQuickPick } from "../../../packages/vscode-ext-host/src/vscode/live-quick-pick.ts";
import { createLiveInputBox } from "../../../packages/vscode-ext-host/src/vscode/live-input-box.ts";
import type { ExtHostBridge } from "../../../packages/vscode-ext-host/src/vscode/bridge.ts";

const scope = createRootScope();
scope.provide(UiQuickInputService);
const service = scope.get(UiQuickInputService);
const handlers: ExtHostBridge["commandHandlers"] = new Map();
const calls: string[] = [];
let release: (() => void) | undefined;
let hold = false;
let delayTextUpdate = false;
let deliverTextUpdate: (() => void) | undefined;
const main = createMainThreadQuickPick(service, (command, event) => {
  queueMicrotask(() => handlers.get(command)?.(event));
});
const textMain = createMainThreadInputBox(service, (command, event) => {
  queueMicrotask(() => handlers.get(command)?.(event));
});
const bridge: ExtHostBridge = {
  commandHandlers: handlers,
  getWorkspaceRoots: () => [],
  async callMain(method, ...args) {
    calls.push(method);
    if (delayTextUpdate && method === "window.updateInputBox") {
      delayTextUpdate = false;
      await new Promise<void>(resolve => {
        deliverTextUpdate = () => { textMain.handle(method, args); resolve(); };
      });
      return;
    }
    if (!main.handle(method, args)) textMain.handle(method, args);
    if (hold) {
      hold = false;
      await new Promise<void>(resolve => { release = resolve; });
    }
  },
};
createApp({
  setup() {
    provideScope(scope);
    return () => h(QuickInputModal);
  },
}).mount("#app");

const drain = async () => {
  await new Promise(resolve => setTimeout(resolve, 0));
  await nextTick();
};

export async function retireMany() {
  for (let index = 0; index < 100; index++) {
    const picker = createLiveQuickPick(bridge);
    picker.items = [{ label: `Picker ${index}` }];
    picker.show();
    picker.dispose();
  }
  await drain();
  handlers.get("__win.quickPick")?.({ id: "retired", generation: 1, type: "hide" });
  return { commands: [...handlers.keys()], active: service.activeRequest.value };
}

export async function ordered() {
  calls.length = 0;
  hold = true;
  const picker = createLiveQuickPick(bridge);
  picker.show();
  picker.value = "Updated";
  picker.hide();
  picker.dispose();
  await drain();
  return [...calls];
}

export async function acknowledge() {
  release?.();
  release = undefined;
  await drain();
  return { calls: [...calls], active: service.activeRequest.value };
}

let retiredItem: WeakRef<object>;
let retiredButton: WeakRef<object>;
let retainedPicker: ReturnType<typeof createLiveQuickPick>;
export async function replaceDynamicItems() {
  const picker = retainedPicker = createLiveQuickPick(bridge);
  const button = { iconPath: new ThemeIcon("gear"), tooltip: "Old configuration" };
  const item = { label: "Old repository", buttons: [button] };
  retiredItem = new WeakRef(item);
  retiredButton = new WeakRef(button);
  picker.items = [item];
  picker.buttons = [button];
  picker.show();
  await drain();
  for (let index = 0; index < 50; index++) {
    picker.items = [{ label: `Repository ${index}` }];
    picker.buttons = [];
  }
  await drain();
}

export function retained() {
  return { item: !!retiredItem.deref(), button: !!retiredButton.deref() };
}

export async function close() {
  retainedPicker.dispose();
  await drain();
}

export async function retireTextMany() {
  for (let index = 0; index < 100; index++) {
    const input = createLiveInputBox(bridge);
    input.value = `Input ${index}`;
    input.show();
    input.dispose();
  }
  await drain();
  handlers.get("__win.inputBox")?.({ id: "retired", generation: 1, type: "hide" });
  return { commands: [...handlers.keys()], active: service.activeRequest.value };
}

export async function orderedText() {
  calls.length = 0;
  hold = true;
  const input = createLiveInputBox(bridge);
  input.show();
  input.value = "Updated";
  input.hide();
  input.dispose();
  await drain();
  return [...calls];
}

let retainedInput: ReturnType<typeof createLiveInputBox>;
export async function replaceTextActions() {
  const input = retainedInput = createLiveInputBox(bridge);
  const button = { iconPath: new ThemeIcon("gear"), tooltip: "Old input action" };
  retiredButton = new WeakRef(button);
  input.buttons = [button];
  input.show();
  await drain();
  for (let index = 0; index < 50; index++) {
    input.buttons = [{ iconPath: new ThemeIcon("refresh"), tooltip: `Action ${index}` }];
  }
  await drain();
}
export function retainedTextAction() { return !!retiredButton.deref(); }
export async function closeText() { retainedInput.dispose(); await drain(); }

export async function delayedTextStatus() {
  const input = retainedInput = createLiveInputBox(bridge);
  input.title = "Delayed validation";
  input.ignoreFocusOut = true;
  input.valueSelection = [0, 0];
  input.onDidChangeValue(value => {
    if (value === "a") {
      input.title = "Validation for a";
      input.validationMessage = { message: "Checking a", severity: 1 };
    }
  });
  input.show();
  await drain();
  delayTextUpdate = true;
}
export function delayedTextState() {
  return { held: !!deliverTextUpdate, value: retainedInput.value };
}
export async function deliverDelayedTextStatus() {
  deliverTextUpdate?.();
  deliverTextUpdate = undefined;
  await drain();
}
export async function reselectText() {
  retainedInput.valueSelection = retainedInput.valueSelection;
  await drain();
}

let abandonedInput: WeakRef<object>;
let abandonedAction: WeakRef<object>;
export async function abandonHiddenText() {
  const input = createLiveInputBox(bridge);
  const action = { iconPath: new ThemeIcon("gear"), tooltip: "Abandoned action" };
  abandonedInput = new WeakRef(input);
  abandonedAction = new WeakRef(action);
  input.buttons = [action];
  input.onDidAccept(() => input.dispose());
  input.show();
  await drain();
  service.cancelActive();
  await drain();
}
export function retainedAbandonedText() {
  return { input: !!abandonedInput.deref(), action: !!abandonedAction.deref() };
}
