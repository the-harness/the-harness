import { defineComponent, h } from "vue";
import { TabDescriptor, UiTabsService } from "@harness/ui-tabs";
import { UiPanelService } from "@harness/ui-panel";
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
export function install() {
  const scope = appScope();
  scope.run(() => tabs().useRenderer({ descriptor: AuditTab, component: defineComponent({ render: () => h("input", { "aria-label": "Dock editor" }) }) }));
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
  const bottomPanel = scope.get(UiPanelService);
  scope.run(() => {
    for (let index = 0; index < count; index++) {
      bottomPanel.usePanel({ id: `dock-panel-${index}`, title: `Audit panel ${index + 1}`, icon: "i-codicon-info", component: { render: () => h("input", { "aria-label": `Panel ${index + 1} content` }) } });
    }
  });
  for (let index = 0; index < count; index++) bottomPanel.open(`dock-panel-${index}`);
  bottomPanel.open("dock-panel-0");
}
export function selectPanel(index: number) { appScope().get(UiPanelService).open(`dock-panel-${index}`); }
