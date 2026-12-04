import { createRootScope } from "@harness/di";
import { provideScope } from "@harness/ui-di";
import { QuickInputModal, UiQuickInputService } from "@harness/ui-quick-input";
import { createApp, h } from "vue";

const scope = createRootScope();
scope.provide(UiQuickInputService);
const service = scope.get(UiQuickInputService);

createApp({
  setup() {
    provideScope(scope);
    return () => h(QuickInputModal);
  },
}).mount("#app");

export function reenter(action: "hide" | "dispose" | "replace") {
  let hides = 0;
  const nested = service.createPicker({ title: "Nested", items: [{ label: "Nested item" }] });
  const previous = service.createPicker({ title: "Previous" }, {
    onHide() {
      hides++;
      if (hides > 1) return;
      previous.show();
      nested.show();
    },
  });
  previous.show();
  if (action === "replace") service.createPicker({ title: "Replacement" }).show();
  else if (action === "dispose") previous.dispose();
  else previous.hide();
  previous.hide();
  return { hides, title: service.activeRequest.value?.options?.title };
}

export function staleInteractions() {
  const events: string[] = [];
  const button = { icon: "i-codicon-arrow-left", tooltip: "Back" };
  const previous = service.createPicker({ buttons: [button] }, {
    onValueChange: () => events.push("value"),
    onActiveChange: () => events.push("active"),
    onSelectionChange: () => events.push("selection"),
    onAccept: () => events.push("accept"),
    onButton: () => events.push("button"),
  });
  previous.show();
  const request = service.activeRequest.value;
  if (request?.kind !== "pick" || !request.picker) throw new Error("Missing live request");
  const interaction = request.picker.interaction;
  const current = service.createPicker({ title: "Current", value: "retained" });
  current.show();
  interaction.value("stale");
  interaction.active([{ label: "stale" }]);
  interaction.selection([{ label: "stale" }]);
  interaction.accept();
  interaction.button(button);
  previous.dispose();
  interaction.value("disposed");
  return { events, value: current.state.value, oldValue: previous.state.value };
}

export function retireScope() {
  let hides = 0;
  const picker = service.createPicker({ title: "Closing" }, {
    onHide() {
      hides++;
      picker.show();
      service.createPicker({ title: "Late" }).show();
      void service.showInputBox({ title: "Late input" });
    },
  });
  picker.show();
  scope.dispose();
  return { hides, active: service.activeRequest.value };
}

export function snapshots() {
  const alpha = { label: "Alpha" };
  const beta = { label: "Beta" };
  const items = [alpha];
  const selected = [alpha];
  const active = [alpha];
  const buttons = [{ icon: "i-codicon-arrow-left", tooltip: "Back" }];
  const picker = service.createPicker({ title: "Snapshot", multiple: true, items, selectedItems: selected, activeItems: active, buttons });
  items.push(beta);
  selected.length = 0;
  active.length = 0;
  buttons.length = 0;
  const initial = { items: picker.state.items.length, selected: picker.state.selectedItems.length, active: picker.state.activeItems.length, buttons: picker.state.buttons.length };
  const next = [alpha, beta];
  picker.update({ items: next });
  next.reverse();
  picker.show();
  return { initial, originalIdentity: picker.state.items[0] === alpha, labels: picker.state.items.map(item => item.label) };
}
