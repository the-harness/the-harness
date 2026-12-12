import { defineComponent, effectScope, h, ref, type EffectScope } from "vue";
import { MenuAction } from "@harness/ui-components-base";
import { UiWorkbenchService } from "@harness/ui-workbench";
import { appScope } from "./app-scope.ts";

let removable: EffectScope | undefined;
export function openView(id: string) { appScope().get(UiWorkbenchService).open(id); }
export function activityPosition(position: "default" | "top" | "bottom") {
  appScope().get(UiWorkbenchService).activityBarLocation.value = position;
}
export function addSecondaryViews() {
  const scope = appScope();
  const workbench = scope.get(UiWorkbenchService);
  scope.run(() => workbench.use({ id: "ux100-secondary-overflow", panels: Array.from({ length: 20 }, (_, index) => ({
    id: `ux100-side-${index}`, title: `Workspace view ${index + 1}`, icon: "i-codicon-symbol-class", location: "right" as const, presentation: "view" as const,
    component: defineComponent({ render: () => h("input", { "aria-label": `Workspace ${index + 1} content` }) }),
  })) }));
  workbench.open("ux100-side-19");
}
export function addRemovableView() {
  const scope = appScope();
  const workbench = scope.get(UiWorkbenchService);
  scope.run(() => {
    removable = effectScope();
    removable.run(() => workbench.use({ id: "ux100-removable", panels: [{
      id: "ux100-removable", title: "Temporary view", icon: "i-codicon-beaker", location: "left", presentation: "view",
      component: defineComponent({ render: () => h("input", { "aria-label": "Temporary view content" }) }),
    }] }));
  });
}
export function removeView() { removable?.stop(); }
export function editors() {
  const scope = appScope();
  const workbench = scope.get(UiWorkbenchService);
  const count = ref(0);
  scope.run(() => workbench.use({ id: "ux100-editor-actions", panels: [{
    id: "ux100-button-editor", title: "Button editor", icon: "i-codicon-file", location: "within", presentation: "editor",
    component: defineComponent({ render: () => h("button", { "aria-label": "Continue editing" }, "Continue editing") }),
  }, {
    id: "ux100-action-editor", title: "Action editor", icon: "i-codicon-file", location: "within", presentation: "editor",
    titleActions: [
      { id: "ux100-run", title: "Run editor action", icon: "i-codicon-play", run: () => count.value++ },
      { id: "ux100-menu", title: "Editor options", icon: "i-codicon-ellipsis", menu: () => [{ id: "options", items: [{ item: new MenuAction({ id: "increment", label: "Increment editor count", run: () => { count.value++; } }) }] }] },
    ],
    component: defineComponent({ render: () => h("div", [h("input", { "aria-label": "Action editor content" }), h("span", { role: "status" }, `Action count ${count.value}`)]) }),
  }] }));
  workbench.open("ux100-button-editor");
  workbench.open("ux100-action-editor");
}
