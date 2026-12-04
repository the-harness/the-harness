import { UiPluginClient } from "@harness/plugins/ui";
import { inject } from "@harness/di";
import { UiCommandsService } from "@harness/ui-commands";
import { UiExtensionsService } from "@harness/ui-extensions";
import { MenuAction } from "@harness/ui-menu";
import { UiQuickInputService } from "@harness/ui-quick-input";
import { NpmPluginSource, NpmPluginsRpc, NpmPluginsStateSync } from "./types.ts";

export function useNpmPluginsWorkbench(): void {
  const plugins = inject(UiExtensionsService);
  const input = inject(UiQuickInputService);
  const pluginClient = inject(UiPluginClient);
  const rpc = pluginClient.rpc.use(NpmPluginsRpc);
  const { updates } = pluginClient.stateSync.use(NpmPluginsStateSync);
  const install = async () => {
    const spec = await input.showInputBox({
      title: "Install from npm",
      placeHolder: "@scope/package",
      prompt: plugins.host ? `Install on ${plugins.host}` : "Install and enable on this Harness instance",
      validateInput: (value) => value.trim() ? undefined : "Enter an npm package name.",
    });
    if (spec?.trim()) await plugins.install(NpmPluginSource.create({ spec: spec.trim() }));
  };
  plugins.titleMenu.groups.install.use((_context, next) => [
    new MenuAction({ id: "from-npm", label: "Install from npm…", run: install }),
    ...next(),
  ]);
  plugins.titleMenu.groups.actions.use((_context, next) => [
    ...next(),
    new MenuAction({
      id: "check-npm-updates", label: "Check for Extension Updates",
      run: () => plugins.perform(() => rpc.checkUpdates()),
    }),
  ]);
  plugins.menu.groups.primary.use(({ plugin }, next) => {
    const version = updates.value?.[plugin.id];
    return [
      new MenuAction({
        id: "update", label: `Update to ${version}`, visible: !!version, disabled: plugin.state === "loading",
        run: () => plugins.perform(() => rpc.update({ id: plugin.id, version: version! })),
      }),
      ...next(),
    ];
  });
  inject(UiCommandsService).useCommand("install-extension-npm", install, {
    title: "Extensions: Install from npm…",
  });
}
