import { ViewPart } from "@harness/ui-components-view";
import { ScopeProvider } from "@harness/ui-di";
import { NotificationCenter, UiNotificationService } from "@harness/ui-notifications";
import { UiPanelService } from "@harness/ui-panel";
import { UiTabsService } from "@harness/ui-tabs";
import type { ExtensionHostClientService } from "@harness/vscode-ext-host/ui";
import { defineComponent, h, onUnmounted } from "vue";
import { watchExtHostViewContainers } from "../../../packages/vscode-ext-host/src/workbench-actions.ts";
import { Scope, UiSecondarySidebarService, UiStorageService, workbenchServices } from "./workbench.fixture.ts";

export async function createContributedPanel(host: unknown) {
  const scope = Scope.createRoot({ id: "contributed-views" });
  scope.provideAll([UiStorageService, UiTabsService, UiNotificationService, ...workbenchServices]);
  await scope.ready();
  const sidebar = scope.get(UiSecondarySidebarService);
  scope.run(() => watchExtHostViewContainers(
    host as ExtensionHostClientService, sidebar, scope.get(UiPanelService), scope.get(UiNotificationService),
  ));
  return defineComponent({
    setup() {
      onUnmounted(() => scope.dispose());
      return () => h("div", { style: "height: 320px" }, [
        h(ViewPart, {
          views: sidebar.panels(), activeId: sidebar.active.value, visible: true, partId: "right",
        }),
        h(ScopeProvider, { scope }, () => h(NotificationCenter)),
      ]);
    },
  });
}
