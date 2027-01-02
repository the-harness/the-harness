import { defineComponent, h } from "vue";
import { UiPanelService } from "@harness/ui-panel";
import { UiPrimarySidebarService } from "@harness/ui-primary-sidebar";
import { UiSecondarySidebarService } from "@harness/ui-secondary-sidebar";
import { appScope } from "./app-scope.ts";

export function prepare() {
  const scope = appScope();
  scope.get(UiPrimarySidebarService).hide();
  scope.get(UiSecondarySidebarService).hide();
}
export function installViews(actions = 0) {
  const scope = appScope();
  const bottomPanel = scope.get(UiPanelService);
  scope.run(() => {
    for (const index of [0, 1]) {
      bottomPanel.usePanel({
        id: `shell-next-${index}`, title: `Shell panel ${index + 1}`, icon: "i-codicon-beaker",
        titleActions: index === 0 ? Array.from({ length: actions }, (_, action) => ({
          id: `shell-action-${action}`, title: `Shell action ${action + 1}`, icon: "i-codicon-play", run() {},
        })) : [],
        component: defineComponent({ render: () => h("input", { "aria-label": `Shell content ${index + 1}` }) }),
      });
    }
  });
  bottomPanel.open("shell-next-1");
  bottomPanel.open("shell-next-0");
}
export function selectView(index: number) { appScope().get(UiPanelService).open(`shell-next-${index}`); }
