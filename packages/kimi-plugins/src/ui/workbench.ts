import { defineSetup, inject } from "@harness/di";
import { UiExtensionClient } from "@harness/extensions/ui";
import { UiCommandsService } from "@harness/ui-commands";
import { UiExtensionsService } from "@harness/ui-extensions";
import { MenuAction } from "@harness/ui-menu";
import { UiQuickInputService } from "@harness/ui-quick-input";
import { UiSettingsService } from "@harness/ui-settings";
import { UiTabsService } from "@harness/ui-workbench";
import { onScopeDispose } from "reactivity";
import {
  createBrowseKimiMarketplaceAction,
  createInstallKimiPluginAction,
} from "./commands.ts";
import KimiMarketplaceDetails from "./KimiMarketplaceDetails.vue";
import KimiMarketplaceSection from "./KimiMarketplaceSection.vue";
import KimiMarketplaceSettings from "./KimiMarketplaceSettings.vue";
import KimiPluginDetails from "./KimiPluginDetails.vue";
import { KimiMarketplaceDetailsTab } from "./marketplace-tab.ts";

export const useKimiPluginsInstallMenu = defineSetup(() => {
  const plugins = inject(UiExtensionsService);
  const input = inject(UiQuickInputService);
  const browseMarketplace = createBrowseKimiMarketplaceAction(
    plugins,
    input,
    inject(UiExtensionClient),
  );
  const install = createInstallKimiPluginAction(plugins, input);
  plugins.titleMenu.groups.install.use((_context, next) => [
    ...next(),
    new MenuAction({
      id: "from-kimi-marketplace",
      label: "Browse Kimi Marketplace…",
      run: browseMarketplace,
    }),
    new MenuAction({
      id: "from-kimi-plugin",
      label: "Install Kimi Plugin…",
      run: install,
    }),
  ]);
});

export const useKimiMarketplaceDetailsTab = defineSetup(() => {
  inject(UiTabsService).useRenderer({
    descriptor: KimiMarketplaceDetailsTab,
    component: KimiMarketplaceDetails,
    icon: "i-codicon-extensions",
    location: "within",
  });
});

export const useKimiMarketplacePanelSection = defineSetup(() => {
  const plugins = inject(UiExtensionsService);
  plugins.panelSections.add(KimiMarketplaceSection);
  onScopeDispose(() => {
    plugins.panelSections.delete(KimiMarketplaceSection);
  });
});

export const useKimiPluginDetailSection = defineSetup(() => {
  const plugins = inject(UiExtensionsService);
  plugins.detailSections.add(KimiPluginDetails);
  onScopeDispose(() => {
    plugins.detailSections.delete(KimiPluginDetails);
  });
});

export const useBrowseKimiMarketplaceCommand = defineSetup(() => {
  const browseMarketplace = createBrowseKimiMarketplaceAction(
    inject(UiExtensionsService),
    inject(UiQuickInputService),
    inject(UiExtensionClient),
  );
  inject(UiCommandsService).useCommand("browse-kimi-marketplace", browseMarketplace, {
    title: "Extensions: Browse Kimi Marketplace…",
  });
});

export const useInstallKimiPluginCommand = defineSetup(() => {
  const install = createInstallKimiPluginAction(
    inject(UiExtensionsService),
    inject(UiQuickInputService),
  );
  inject(UiCommandsService).useCommand("install-extension-kimi", install, {
    title: "Extensions: Install Kimi Plugin…",
  });
});

export const useKimiMarketplaceSettings = defineSetup(() => {
  inject(UiSettingsService).use({
    id: "extensions",
    label: "Extensions",
    scope: "harness",
    component: KimiMarketplaceSettings,
  });
});
