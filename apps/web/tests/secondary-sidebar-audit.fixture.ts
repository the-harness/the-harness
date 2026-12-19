import { defineComponent, h, shallowReactive } from "vue";
import type { ViewPanel } from "@harness/ui-components-view";
import { UiSecondarySidebarService } from "@harness/ui-secondary-sidebar";
import { appScope } from "./app-scope.ts";

let panel: { -readonly [K in keyof ViewPanel]: ViewPanel[K] };
export function install() {
  const scope = appScope();
  const secondarySidebar = scope.get(UiSecondarySidebarService);
  panel = shallowReactive({
    id: "secondary-audit", title: "Workspace notes", icon: "i-codicon-note",
    titleActions: [{ id: "secondary-refresh", title: "Refresh notes", icon: "i-codicon-refresh", run() {} }],
    component: defineComponent({ render: () => h("div", { style: "padding: 16px; display: grid; gap: 12px" }, [
      h("label", { style: "display: grid; gap: 4px" }, ["Find note", h("input", { "aria-label": "Find note" })]),
      h("label", { style: "display: grid; gap: 4px" }, ["Note title", h("input", { "aria-label": "Note title" })]),
    ]) }),
  });
  scope.run(() => secondarySidebar.usePanel(panel));
  secondarySidebar.open(panel.id);
}
export function updateActions() {
  panel.titleActions = [{ id: "secondary-save", title: "Save notes", icon: "i-codicon-save", run() {} }];
}

export function replaceContent() {
  panel.component = defineComponent({ render: () => h("input", { "aria-label": "Replacement note title" }) });
}
