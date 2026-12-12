import { defineComponent, h } from "vue";
import { TabDescriptor, UiTabsService, UiWorkbenchService } from "@harness/ui-workbench";
import { appScope } from "./app-scope.ts";
import { variant } from "@harness/variants";
@variant("test:shell-round3:tab")
class AuditTab extends TabDescriptor {
  declare readonly id: string;
  declare readonly title: string;
  constructor(input: {id: string; title: string}) { super(input); }
  get key() { return this.id; }
  get defaultTitle() { return this.title; }
}
export function openTabs() {
  const scope = appScope();
  const tabs = scope.get(UiTabsService);
  scope.run(() => tabs.useRenderer({ descriptor: AuditTab, icon: "i-codicon-file", component: defineComponent({ setup: () => () => h("div", [h("input", { disabled: true, "aria-label": "Unavailable input" }), h("input", { "aria-label": "Available input" })]) }) }));
  tabs.open(new AuditTab({id: "first", title: "Return target"}));
  tabs.open(new AuditTab({id: "second", title: "A very long tab title ".repeat(20)}));
}
export function setLocation(position: "default" | "top" | "bottom" | "hidden") {
  appScope().get(UiWorkbenchService).activityBarLocation.value = position;
}
