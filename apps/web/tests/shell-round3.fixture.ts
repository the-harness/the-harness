import { defineComponent, h } from "vue";
import { TabDescriptor, UiTabsService } from "@harness/ui-tabs";
import { UiPrimarySidebarService } from "@harness/ui-primary-sidebar";
import { appScope } from "./app-scope.ts";
import { variant } from "@harness/variants";
import { z } from "zod";
@variant("test:shell-round3:tab")
class AuditTab extends TabDescriptor.withFields({
  id: z.string(),
  title: z.string(),
}) {
  get key() { return this.id; }
  get defaultTitle() { return this.title; }
}
export function openTabs() {
  const scope = appScope();
  const tabs = scope.get(UiTabsService);
  scope.run(() => tabs.useRenderer({ descriptor: AuditTab, icon: "i-codicon-file", component: defineComponent({ setup: () => () => h("div", [h("input", { disabled: true, "aria-label": "Unavailable input" }), h("input", { "aria-label": "Available input" })]) }) }));
  tabs.open(AuditTab.create({id: "first", title: "Return target"}));
  tabs.open(AuditTab.create({id: "second", title: "A very long tab title ".repeat(20)}));
}
export function setLocation(position: "side" | "top" | "bottom") {
  appScope().get(UiPrimarySidebarService).activityBarLocation.value = position;
}
