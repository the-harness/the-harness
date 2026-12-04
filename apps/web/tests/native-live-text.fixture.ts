import { createRootScope } from "@harness/di";
import { provideScope } from "@harness/ui-di";
import { QuickInputModal, UiQuickInputService, type TextInputAction, type TextInputController, type TextInputState } from "@harness/ui-quick-input";
import { createApp, h, nextTick } from "vue";

const scope = createRootScope();
scope.provide(UiQuickInputService);
const service = scope.get(UiQuickInputService);
createApp({ setup() { provideScope(scope); return () => h(QuickInputModal); } }).mount("#app");

let input: TextInputController;
let events: string[] = [];
let identities: boolean[] = [];
const actions: TextInputAction[] = [
  { icon: "i-codicon-arrow-left", tooltip: "Header action" },
  { icon: "i-codicon-folder", tooltip: "After field action", placement: "after-field" as const },
  { icon: "i-codicon-close", tooltip: "In field action", placement: "in-field" as const },
];
let originalRequest: unknown;
export function open(initial: Partial<TextInputState> = {}) {
  events = [];
  identities = [];
  input = service.createTextInput({ title: "Native text", value: "prefilled", actions, ignoreFocusOut: true, ...initial }, {
    onValueChange: value => events.push(`value:${value}`),
    onAccept: value => events.push(`accept:${value}`),
    onHide: () => events.push("hide"),
    onAction: action => { events.push(`action:${action.tooltip}`); identities.push(actions.includes(action)); },
  });
  input.show();
  originalRequest = service.activeRequest.value;
}
export function update(patch: Partial<TextInputState>) { input.update(patch); }
export async function asyncStatus() {
  await Promise.resolve();
  input.update({ title: "Updated title", busy: true, validation: { message: "Checking", severity: "info" } });
}
export function result() {
  return { events: [...events], identities: [...identities], value: input.state.value, sameRequest: service.activeRequest.value === originalRequest, visible: !!service.activeRequest.value };
}
export function reenter(action: "hide" | "dispose" | "replace") {
  let hides = 0;
  const nested = service.createTextInput({ title: "Nested" });
  const previous = service.createTextInput({ title: "Previous" }, {
    onHide() { hides++; if (hides > 1) return; previous.show(); nested.show(); },
  });
  previous.show();
  if (action === "replace") service.createTextInput({ title: "Replacement" }).show();
  else if (action === "dispose") previous.dispose();
  else previous.hide();
  previous.hide();
  return { hides, title: service.activeRequest.value?.options?.title };
}
export async function staleDom() {
  open();
  await nextTick();
  const oldField = document.querySelector<HTMLInputElement>(".quick-input-field")!;
  const oldAction = document.querySelector<HTMLButtonElement>('button[title="Header action"]')!;
  const oldRequest = service.activeRequest.value;
  if (oldRequest?.kind !== "input" || !oldRequest.textInput) throw new Error("Missing input");
  const interaction = oldRequest.textInput.interaction;
  const previous = input;
  const current = service.createTextInput({ title: "Current", value: "retained" }, {
    onValueChange: value => events.push(`current-value:${value}`),
    onAccept: value => events.push(`current-accept:${value}`),
  });
  current.show();
  await nextTick();
  events = [];
  oldField.value = "stale";
  oldField.dispatchEvent(new Event("input", { bubbles: true }));
  oldField.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  oldAction.click();
  interaction.value("stale-direct");
  interaction.accept();
  interaction.action(actions[0]!);
  previous.dispose();
  interaction.value("disposed");
  return { events: [...events], value: current.state.value, oldValue: previous.state.value };
}
export function retireScope() {
  let hides = 0;
  const closing = service.createTextInput({ title: "Closing" }, {
    onHide() { hides++; closing.show(); service.createTextInput({ title: "Late" }).show(); void service.showInputBox({ title: "Late one shot" }); },
  });
  closing.show();
  scope.dispose();
  return { hides, active: service.activeRequest.value };
}
export function snapshots() {
  const action = { icon: "i-codicon-folder", tooltip: "Original" };
  const originalActions = [action];
  const selection: [number, number] = [1, 3];
  const controller = service.createTextInput({ value: "original", actions: originalActions, selection });
  originalActions.length = 0;
  selection[0] = 5;
  const initial = { count: controller.state.actions.length, identity: controller.state.actions[0] === action, selection: [...controller.state.selection!] };
  const nextActions = [action];
  const nextSelection: [number, number] = [2, 2];
  controller.update({ actions: nextActions, selection: nextSelection });
  nextActions.length = 0;
  nextSelection[1] = 7;
  return { initial, updated: { count: controller.state.actions.length, identity: controller.state.actions[0] === action, selection: [...controller.state.selection!] } };
}
