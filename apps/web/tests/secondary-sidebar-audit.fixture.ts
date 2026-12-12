import { defineComponent, h, shallowReactive } from "vue";
import { UiWorkbenchService, type PanelDefinition } from "@harness/ui-workbench";
import { appScope } from "./app-scope.ts";

let panel: PanelDefinition;
export function install() {
  const scope = appScope();
  const workbench = scope.get(UiWorkbenchService);
  panel = shallowReactive({
    id: "secondary-audit", title: "Workspace notes", icon: "i-codicon-note",
    location: "right", presentation: "view",
    titleActions: [{ id: "secondary-refresh", title: "Refresh notes", icon: "i-codicon-refresh", run() {} }],
    component: defineComponent({ render: () => h("div", { style: "padding: 16px; display: grid; gap: 12px" }, [
      h("label", { style: "display: grid; gap: 4px" }, ["Find note", h("input", { "aria-label": "Find note" })]),
      h("label", { style: "display: grid; gap: 4px" }, ["Note title", h("input", { "aria-label": "Note title" })]),
    ]) }),
  });
  scope.run(() => workbench.use({ id: "secondary-audit", panels: [panel] }));
  workbench.open(panel.id);
}
export function updateActions() {
  panel.titleActions = [{ id: "secondary-save", title: "Save notes", icon: "i-codicon-save", run() {} }];
}

export function replaceContent() {
  panel.component = defineComponent({ render: () => h("input", { "aria-label": "Replacement note title" }) });
}
