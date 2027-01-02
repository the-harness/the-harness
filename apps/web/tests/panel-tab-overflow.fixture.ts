import { h } from "vue";
import { UiPanelService } from "@harness/ui-panel";
import { appScope } from "./app-scope.ts";

export function install() {
  const scope = appScope();
  const bottomPanel = scope.get(UiPanelService);
  scope.run(() => {
    for (let index = 0; index < 7; index++) {
      bottomPanel.usePanel({
        id: `overflow-${index}`,
        title: `Diagnostics ${index + 1}`,
        icon: "i-codicon-info",
        component: { render: () => h("p", `Diagnostics ${index + 1} content`) },
      });
    }
  });
  for (let index = 0; index < 7; index++) bottomPanel.open(`overflow-${index}`);
  bottomPanel.open("overflow-0");
}

export function activateLast() {
  appScope().get(UiPanelService).open("overflow-6");
}
