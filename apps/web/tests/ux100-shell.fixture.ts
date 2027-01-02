import { computed, defineComponent, effectScope, h, ref, type EffectScope } from "vue";
import { MenuAction } from "@harness/ui-components-base";
import { UiPanelService } from "@harness/ui-panel";
import { UiPrimarySidebarService } from "@harness/ui-primary-sidebar";
import { UiSecondarySidebarService } from "@harness/ui-secondary-sidebar";
import { TabDescriptor, UiTabsService } from "@harness/ui-tabs";
import { variant } from "@harness/variants";
import { appScope } from "./app-scope.ts";

@variant("test:ux100-shell:button-editor")
class ButtonEditorTab extends TabDescriptor {
  get key() { return "ux100-button-editor"; }
  get defaultTitle() { return "Button editor"; }
}

@variant("test:ux100-shell:action-editor")
class ActionEditorTab extends TabDescriptor {
  get key() { return "ux100-action-editor"; }
  get defaultTitle() { return "Action editor"; }
}

let removable: EffectScope | undefined;
export function openView(id: string) {
  const scope = appScope();
  scope.get(UiPrimarySidebarService).open(id);
  scope.get(UiSecondarySidebarService).open(id);
  scope.get(UiPanelService).open(id);
}
export function activityPosition(position: "side" | "top" | "bottom") {
  appScope().get(UiPrimarySidebarService).activityBarLocation.value = position;
}
export function addSecondaryViews() {
  const scope = appScope();
  const secondarySidebar = scope.get(UiSecondarySidebarService);
  scope.run(() => {
    for (let index = 0; index < 20; index++) {
      secondarySidebar.usePanel({
        id: `ux100-side-${index}`, title: `Workspace view ${index + 1}`, icon: "i-codicon-symbol-class",
        component: defineComponent({ render: () => h("input", { "aria-label": `Workspace ${index + 1} content` }) }),
      });
    }
  });
  secondarySidebar.open("ux100-side-19");
}
export function addRemovableView() {
  const scope = appScope();
  const primarySidebar = scope.get(UiPrimarySidebarService);
  scope.run(() => {
    removable = effectScope();
    removable.run(() => primarySidebar.usePanel({
      id: "ux100-removable", title: "Temporary view", icon: "i-codicon-beaker",
      component: defineComponent({ render: () => h("input", { "aria-label": "Temporary view content" }) }),
    }));
  });
}
export function removeView() { removable?.stop(); }
export function editors() {
  const scope = appScope();
  const tabs = scope.get(UiTabsService);
  const count = ref(0);
  scope.run(() => {
    tabs.useRenderer({
      descriptor: ButtonEditorTab,
      icon: "i-codicon-file",
      component: defineComponent({ render: () => h("button", { "aria-label": "Continue editing" }, "Continue editing") }),
    });
    tabs.useRenderer({
      descriptor: ActionEditorTab,
      icon: "i-codicon-file",
      titleActions: [
        { id: "ux100-run", title: "Run editor action", icon: "i-codicon-play", run: () => count.value++ },
        { id: "ux100-menu", title: "Editor options", icon: "i-codicon-ellipsis", menu: computed(() => [{ id: "options", items: [{ item: MenuAction.create({ id: "increment", label: "Increment editor count", run: () => { count.value++; } }) }] }]) },
      ],
      component: defineComponent({ render: () => h("div", [h("input", { "aria-label": "Action editor content" }), h("span", { role: "status" }, `Action count ${count.value}`)]) }),
    });
  });
  tabs.open(ButtonEditorTab.create());
  tabs.open(ActionEditorTab.create());
}
