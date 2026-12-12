import type { UiExtensionClient } from "@harness/extensions/ui";
import type { UiExtensionsService } from "@harness/ui-extensions";
import type { UiQuickInputService } from "@harness/ui-quick-input";
import { KimiPluginSource, KimiPluginsRpc } from "../types.ts";

export function createInstallKimiPluginAction(
  plugins: UiExtensionsService,
  input: UiQuickInputService,
) {
  return async () => {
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
}

export function createBrowseKimiMarketplaceAction(
  plugins: UiExtensionsService,
  input: UiQuickInputService,
  pluginClient: UiExtensionClient,
) {
  const rpc = pluginClient.rpc.use(KimiPluginsRpc);
  return async () => {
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
          displayName: picked.entry.displayName,
          iconUrl: picked.entry.iconUrl,
        }),
      );
    }
  };
}
