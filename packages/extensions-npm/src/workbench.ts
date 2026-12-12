import { UiExtensionClient } from "@harness/extensions/ui";
import { defineSetup, inject } from "@harness/di";
import { UiCommandsService } from "@harness/ui-commands";
import { UiExtensionsService } from "@harness/ui-extensions";
import { MenuAction } from "@harness/ui-menu";
import { UiQuickInputService } from "@harness/ui-quick-input";
import { NpmExtensionSource, NpmExtensionsRpc, NpmExtensionsStateSync } from "./types.ts";

export const useNpmExtensionInstallMenuItem = defineSetup(() => {
  const extensions = inject(UiExtensionsService);
  const commands = inject(UiCommandsService);
  extensions.titleMenu.groups.install.use((_context, next) => [
    new MenuAction({
      id: "from-npm",
      label: "Install from npm…",
      run: () => commands.execute("install-extension-npm"),
    }),
    ...next(),
  ]);
});

export const useNpmExtensionCheckUpdatesMenuItem = defineSetup(() => {
  const extensions = inject(UiExtensionsService);
  const rpc = inject(UiExtensionClient).rpc.use(NpmExtensionsRpc);
  extensions.titleMenu.groups.actions.use((_context, next) => [
    ...next(),
    new MenuAction({
      id: "check-npm-updates",
      label: "Check for Extension Updates",
      run: () => extensions.perform(() => rpc.checkUpdates()),
    }),
  ]);
});

export const useNpmExtensionUpdateMenuItem = defineSetup(() => {
  const extensions = inject(UiExtensionsService);
  const extensionClient = inject(UiExtensionClient);
  const rpc = extensionClient.rpc.use(NpmExtensionsRpc);
  const { updates } = extensionClient.stateSync.use(NpmExtensionsStateSync);
  extensions.menu.groups.primary.use(({ extension }, next) => {
    const version = updates.value?.[extension.id];
    return [
      new MenuAction({
        id: "update",
        label: `Update to ${version}`,
        visible: !!version,
        disabled: extension.state === "loading",
        run: () => extensions.perform(() => rpc.update({ id: extension.id, version: version! })),
      }),
      ...next(),
    ];
  });
});

export const useInstallNpmExtensionCommand = defineSetup(() => {
  const extensions = inject(UiExtensionsService);
  const input = inject(UiQuickInputService);
  inject(UiCommandsService).useCommand(
    "install-extension-npm",
    async () => {
      const spec = await input.showInputBox({
        title: "Install from npm",
        placeHolder: "@scope/package",
        prompt: extensions.host
          ? `Install on ${extensions.host}`
          : "Install and enable on this Harness instance",
        validateInput: (value) => (value.trim() ? undefined : "Enter an npm package name."),
      });
      if (spec?.trim()) await extensions.install(NpmExtensionSource.create({ spec: spec.trim() }));
    },
    {
      title: "Extensions: Install from npm…",
    },
  );
});
