import { UiTabsService } from "@harness/ui-tabs";
import { appScope } from "./app-scope.ts";

export function moveTabToNewGroup(title: string) {
  const tabs = appScope().get(UiTabsService);
  const tab = [...tabs.tabs.values()].find((item) => item.title === title);
  if (!tab) throw new Error(`Tab not found: ${title}`);
  tabs.moveToNewGroup(tab.tabId, tabs.groupForPanel(tab.tabId)!, "right");
}
