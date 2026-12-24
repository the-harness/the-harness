import { Scope } from "@harness/di";
import type { ViewPanel } from "@harness/ui-components-view";
import { UiSecondarySidebarService } from "@harness/ui-secondary-sidebar";
import { UiStorageService } from "@harness/ui-storage";
import { UiTabsService } from "@harness/ui-tabs";
import { workbenchServices } from "./workbench.fixture.ts";
import { watchSyncEffect } from "vue";

export function exerciseExtensionRegistry() {
  const root = Scope.createRoot();
  try {
    root.provideAll([UiStorageService, UiTabsService, ...workbenchServices]);
    const secondarySidebar = root.get(UiSecondarySidebarService);
    const owner = root.createChild();
    const panel: ViewPanel = {
      id: "example",
      title: "Example",
      icon: "i-codicon-eye",
      component: {},
    };
    const registrations: boolean[] = [];
    root.run(() => {
      watchSyncEffect(() => {
        registrations.push(secondarySidebar.panels().some((item) => item.id === panel.id));
      });
    });

    owner.run(() => secondarySidebar.usePanel(panel));
    const snapshot = secondarySidebar.panels();
    snapshot.splice(0, snapshot.length);
    const bypassed = secondarySidebar.panels().length === 0;
    const retained = secondarySidebar.panels().some((item) => item.id === panel.id);

    owner.dispose();
    return { bypassed, retained, registrations };
  } finally {
    root.dispose();
  }
}
