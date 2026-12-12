import { h } from "vue";
import { UiWorkbenchService } from "@harness/ui-workbench";
import { appScope } from "./app-scope.ts";

export function install() {
  const scope = appScope();
  const workbench = scope.get(UiWorkbenchService);
  scope.run(() => workbench.use({
    id: "panel-overflow-fixture",
    panels: Array.from({ length: 7 }, (_, index) => ({
      id: `overflow-${index}`,
      title: `Diagnostics ${index + 1}`,
      icon: "i-codicon-info",
      location: "below" as const,
      presentation: "view" as const,
      component: { render: () => h("p", `Diagnostics ${index + 1} content`) },
    })),
  }));
  for (let index = 0; index < 7; index++) workbench.open(`overflow-${index}`);
  workbench.open("overflow-0");
}

export function activateLast() {
  appScope().get(UiWorkbenchService).open("overflow-6");
}
