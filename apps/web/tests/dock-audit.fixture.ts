import { defineComponent, h } from "vue";
import { TabDescriptor, UiTabsService, UiWorkbenchService } from "@harness/ui-workbench";
import { variant } from "@harness/variants";
import { appScope } from "./app-scope.ts";

@variant("test:dock-audit:tab")
class AuditTab extends TabDescriptor {
  declare readonly name: string;
  constructor(input: { name: string }) { super(input); }
  get key() { return `dock-audit:${this.name}`; }
  get defaultTitle() { return this.name; }
}
const tabs = () => appScope().get(UiTabsService);
export function install(location?: "within") {
  const scope = appScope();
  scope.run(() => tabs().useRenderer({ descriptor: AuditTab, location, component: defineComponent({ render: () => h("input", { "aria-label": "Dock editor" }) }) }));
}
export function open(name: string) { return tabs().open(new AuditTab({ name })).tabId; }
export function move(name: string, targetName?: string) {
  const tab = [...tabs().tabs.values()].find((tab) => tab.title === name)!;
  if (targetName) {
    const target = [...tabs().tabs.values()].find((tab) => tab.title === targetName)!;
    tabs().move(tab.tabId, tabs().groupForPanel(target.tabId)!);
    return;
  }
  return tabs().moveToNewGroup(tab.tabId, tabs().groupForPanel(tab.tabId)!, "right");
}
export function state() { return tabs().groups.value.map((group) => ({ ...group, titles: group.tabIds.map((id) => tabs().get(id)?.title) })); }
export function panels(count = 3) {
  const scope = appScope();
  const workbench = scope.get(UiWorkbenchService);
  scope.run(() => workbench.use({ id: "dock-audit-panels", panels: Array.from({ length: count }, (_, index) => ({ id: `dock-panel-${index}`, title: `Audit panel ${index + 1}`, icon: "i-codicon-info", location: "below" as const, presentation: "view" as const, component: { render: () => h("input", { "aria-label": `Panel ${index + 1} content` }) } })) }));
  for (let index = 0; index < count; index++) workbench.open(`dock-panel-${index}`);
  workbench.open("dock-panel-0");
}
export function selectPanel(index: number) { appScope().get(UiWorkbenchService).open(`dock-panel-${index}`); }
