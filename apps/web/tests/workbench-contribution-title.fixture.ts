import type { Scope } from "@harness/di";
import { TabDescriptor, UiTabsService } from "@harness/ui-tabs";
import { variant } from "@harness/variants";
import { appScope } from "./app-scope.ts";

@variant("test:contribution-title:report")
class ContributedReportTab extends TabDescriptor {
  get key() {
    return "contributed-report";
  }
  get defaultTitle() {
    return "Original report";
  }
}

export async function openContributedReport() {
  const root = appScope();
  const tabs = root.get(UiTabsService);
  const owner = root.createChild();
  await owner.ready();
  const original = owner.createChild();
  await original.ready();

  function register(scope: Scope, title: string) {
    scope.run(() =>
      tabs.useRenderer({
        descriptor: ContributedReportTab,
        icon: "i-codicon-report",
        component: () => `${title} content`,
      }),
    );
  }

  register(original, "Original report");
  const tab = tabs.open(ContributedReportTab.create());
  return {
    tabId: tab.tabId,
    async replace() {
      const replacement = owner.createChild();
      await replacement.ready();
      register(replacement, "Updated report");
      tab.title = "Updated report";
      original.dispose();
    },
    dispose() {
      tabs.close(tab.tabId);
      owner.dispose();
    },
  };
}
