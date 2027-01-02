import { defineComponent, h } from "vue";
import { UiPrimarySidebarService } from "@harness/ui-primary-sidebar";
import { UiSecondarySidebarService } from "@harness/ui-secondary-sidebar";
import { StatusBarSlot, UiStatusBarService } from "@harness/ui-status-bar";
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

export function setPosition(position: "side" | "top" | "bottom") {
  appScope().get(UiPrimarySidebarService).activityBarLocation.value = position;
}

export function addViews() {
  const scope = appScope();
  scope.run(() => {
    const primarySidebar = scope.get(UiPrimarySidebarService);
    const secondarySidebar = scope.get(UiSecondarySidebarService);
    for (const location of ["left", "right"] as const) {
      (location === "left" ? primarySidebar : secondarySidebar).usePanel({
        id: `shell-dec09-${location}`,
        title: `Audit ${location} view`,
        icon: "i-codicon-beaker",
        component: defineComponent({
          render: () => h("div", [
            h("input", { disabled: true, "aria-label": `Disabled ${location} input` }),
            h("input", { "aria-label": `Audit ${location} input` }),
          ]),
        }),
      });
    }
  });
}

export function openView(part: "left" | "right") {
  (part === "left"
    ? appScope().get(UiPrimarySidebarService)
    : appScope().get(UiSecondarySidebarService)
  ).open(`shell-dec09-${part}`);
}

export function addStatusInput() {
  appScope().run(() => StatusBarSlot.use(defineComponent({
    render: () => h("input", {
      "aria-label": "Status filter", style: "width: 120px; height: 20px",
    }),
  })));
}
