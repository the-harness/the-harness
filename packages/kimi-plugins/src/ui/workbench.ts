import { UiPluginClient } from "@harness/plugins/ui";
import { inject } from "@harness/di";
import { UiCommandsService } from "@harness/ui-commands";
import { UiExtensionsService } from "@harness/ui-extensions";
import { MenuAction } from "@harness/ui-menu";
import { UiQuickInputService } from "@harness/ui-quick-input";
import { UiSettingsService } from "@harness/ui-settings";
import { UiTabsService } from "@harness/ui-workbench";
import { onScopeDispose } from "reactivity";
import KimiMarketplaceDetails from "./KimiMarketplaceDetails.vue";
import KimiMarketplaceSection from "./KimiMarketplaceSection.vue";
import KimiMarketplaceSettings from "./KimiMarketplaceSettings.vue";
import KimiPluginDetails from "./KimiPluginDetails.vue";
import { KimiMarketplaceDetailsTab } from "./marketplace-tab.ts";
import { KimiPluginSource, KimiPluginsRpc } from "../types.ts";

export function useKimiPluginsWorkbench(): void {
  const plugins = inject(UiExtensionsService);
  const input = inject(UiQuickInputService);
  const pluginClient = inject(UiPluginClient);
  const rpc = pluginClient.rpc.use(KimiPluginsRpc);

  const install = async () => {
    const location = await input.showInputBox({
      title: "Install Kimi Plugin",
      placeHolder: "/path/to/plugin or https://github.com/owner/repo",
      prompt: plugins.host
        ? `Install Kimi Plugin on ${plugins.host}`
        : "Install and enable a Kimi Plugin (local directory, GitHub URL, or .zip URL)",
      validateInput: (value) => (value.trim() ? undefined : "Enter a plugin directory path or URL."),
    });
    if (location?.trim()) {
      await plugins.install(KimiPluginSource.create({ location: location.trim() }));
    }
  };

  const browseMarketplace = async () => {
    const entries = await rpc.listMarketplace();
    const picked = await input.showQuickPick(
      entries.map((entry) => ({
        label: entry.displayName,
        description: entry.version ? `${entry.id} · v${entry.version}` : entry.id,
        detail: entry.shortDescription || entry.description,
        entry,
      })),
      {
        title: "Kimi Plugin Marketplace",
        placeHolder: "Select a Kimi plugin to install",
        matchOnDescription: true,
        matchOnDetail: true,
      },
    );
    if (picked) {
      await plugins.install(
        KimiPluginSource.create({
          location: picked.entry.source,
          sha256sum: picked.entry.sha256sum,
        }),
      );
    }
  };

  plugins.titleMenu.groups.install.use((_context, next) => [
    ...next(),
    new MenuAction({ id: "from-kimi-marketplace", label: "Browse Kimi Marketplace…", run: browseMarketplace }),
    new MenuAction({ id: "from-kimi-plugin", label: "Install Kimi Plugin…", run: install }),
  ]);

  inject(UiTabsService).useRenderer({
    descriptor: KimiMarketplaceDetailsTab,
    component: KimiMarketplaceDetails,
    icon: "i-codicon-extensions",
    location: "within",
  });

  plugins.panelSections.add(KimiMarketplaceSection);
  plugins.detailSections.add(KimiPluginDetails);
  onScopeDispose(() => {
    plugins.panelSections.delete(KimiMarketplaceSection);
    plugins.detailSections.delete(KimiPluginDetails);
  });

  const commands = inject(UiCommandsService);
  commands.useCommand("browse-kimi-marketplace", browseMarketplace, {
    title: "Extensions: Browse Kimi Marketplace…",
  });
  commands.useCommand("install-extension-kimi", install, {
    title: "Extensions: Install Kimi Plugin…",
  });

  inject(UiSettingsService).use({
    id: "extensions",
    label: "Extensions",
    scope: "harness",
    component: KimiMarketplaceSettings,
  });
}
