import { defineComponent, h } from "vue";
import { UiWorkbenchService } from "@harness/ui-workbench";
import { appScope } from "./app-scope.ts";

export function prepare() {
  const workbench = appScope().get(UiWorkbenchService);
  workbench.hidePart("left");
  workbench.hidePart("right");
}
export function installViews(actions = 0) {
  const scope = appScope();
  const workbench = scope.get(UiWorkbenchService);
  scope.run(() => workbench.use({ id: "shell-next", panels: [0, 1].map((index) => ({
    id: `shell-next-${index}`, title: `Shell panel ${index + 1}`, icon: "i-codicon-beaker",
    location: "below" as const, presentation: "view" as const,
    titleActions: index === 0 ? Array.from({ length: actions }, (_, action) => ({
      id: `shell-action-${action}`, title: `Shell action ${action + 1}`, icon: "i-codicon-play", run() {},
    })) : [],
    component: defineComponent({ render: () => h("input", { "aria-label": `Shell content ${index + 1}` }) }),
  })) }));
  workbench.open("shell-next-1");
  workbench.open("shell-next-0");
}
export function selectView(index: number) { appScope().get(UiWorkbenchService).open(`shell-next-${index}`); }
