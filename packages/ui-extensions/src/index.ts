import { inject, useServices } from "@harness/di";
import { UiCommandsService } from "@harness/ui-commands";
import { UiTabsService, UiWorkbenchService } from "@harness/ui-workbench";
import { PluginDetailsTab } from "./details-tab.ts";
import { useFolderPlugins } from "./folder.ts";
import PluginDetails from "./PluginDetails.vue";
import PluginsPanel from "./PluginsPanel.vue";
import { UiExtensionsService } from "./service.ts";

export { default as ExtensionRow } from "./ExtensionRow.vue";
export { resolvePluginMenu, type PluginMenuContext } from "./menus.ts";
export { UiExtensionsService } from "./service.ts";

export function useExtensionsWorkbench(): void {
  useServices([UiExtensionsService]);
  const workbench = inject(UiWorkbenchService);
  const plugins = inject(UiExtensionsService);
  useFolderPlugins();
  inject(UiTabsService).useRenderer({
    descriptor: PluginDetailsTab,
    component: PluginDetails,
    icon: "i-codicon-extensions",
    location: "within",
  });
  workbench.use({
    id: "harness.extensions",
    panels: [
      {
        id: "extensions",
        title: "Extensions",
        icon: "i-codicon-extensions",
        component: PluginsPanel,
        location: "left",
        presentation: "view",
        titleActions: [{
          id: "manage-extensions",
          title: "Extensions Actions",
          icon: "i-codicon-ellipsis",
          menu: () => plugins.titleMenu.resolve(),
        }],
      },
    ],
  });
  inject(UiCommandsService).useCommand("show-extensions", () => workbench.open("extensions"), {
    title: "Show Extensions",
    icon: "i-codicon-extensions",
  });
}
