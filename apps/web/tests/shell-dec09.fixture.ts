import { defineComponent, h } from "vue";
import { UiWorkbenchService, StatusBarSlot } from "@harness/ui-workbench";
import { UiStatusBarService } from "@harness/ui-status-bar";
import { UiCommandsService } from "@harness/ui-commands";
import { appScope } from "./app-scope.ts";

export function addStatus(options: {
  id: string;
  text: string;
  tooltip?: string | { markdown: string };
  command?: string;
  background?: "warning" | "error";
}) {
  const scope = appScope();
  const item = scope.run(() => {
    if (options.command) scope.get(UiCommandsService).useCommand(options.command, () => {});
    return scope.get(UiStatusBarService).useItem({ id: options.id });
  });
  Object.assign(item, options, { visible: true });
}

export function setPosition(position: "default" | "top" | "bottom" | "hidden") {
  appScope().get(UiWorkbenchService).activityBarLocation.value = position;
}

export function addViews() {
  const scope = appScope();
  scope.run(() => scope.get(UiWorkbenchService).use({
    id: "shell-dec09",
    panels: ["left", "right"].map((location) => ({
      id: `shell-dec09-${location}`,
      title: `Audit ${location} view`,
      icon: "i-codicon-beaker",
      location: location as "left" | "right",
      presentation: "view",
      component: defineComponent({
        render: () => h("div", [
          h("input", { disabled: true, "aria-label": `Disabled ${location} input` }),
          h("input", { "aria-label": `Audit ${location} input` }),
        ]),
      }),
    })),
  }));
}

export function openView(part: "left" | "right") {
  appScope().get(UiWorkbenchService).open(`shell-dec09-${part}`);
}

export function addStatusInput() {
  appScope().run(() => StatusBarSlot.use(defineComponent({
    render: () => h("input", {
      "aria-label": "Status filter", style: "width: 120px; height: 20px",
    }),
  })));
}
