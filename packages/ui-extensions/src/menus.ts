import type { PluginInfo } from "@harness/plugins/types";
import { Menu, MenuAction } from "@harness/ui-menu";
import type { UiExtensionsService } from "./service.ts";

export interface PluginMenuContext {
  readonly plugin: PluginInfo;
}

export function createPluginMenu(plugins: UiExtensionsService) {
  return new Menu({
    primary: ({ plugin }: PluginMenuContext) => [
      new MenuAction({
        id: "retry", label: "Retry", visible: plugin.state === "failed",
        run: () => plugin.enabled ? plugins.refresh(plugin.id) : plugins.enable(plugin.id),
      }),
    ],
    manage: ({ plugin }: PluginMenuContext) => {
      const disabled = plugin.state === "loading";
      return [
        new MenuAction({
          id: plugin.enabled ? "disable" : "enable", label: plugin.enabled ? "Disable" : "Enable", disabled,
          run: () => plugin.enabled ? plugins.disable(plugin.id) : plugins.enable(plugin.id),
        }),
        new MenuAction({ id: "uninstall", label: "Uninstall", disabled, run: () => plugins.uninstall(plugin.id) }),
      ];
    },
  });
}

export function createTitleMenu() {
  return new Menu<void, "install" | "actions">({ install: () => [], actions: () => [] });
}

export function resolvePluginMenu(plugins: UiExtensionsService, plugin: PluginInfo) {
  const groups = plugins.menu.resolve({ plugin });
  return {
    primary: groups.filter(({ id }) => id === "primary").flatMap(({ items }) =>
      items.flatMap(({ item }) => item instanceof MenuAction ? [item] : [])),
    manage: groups.filter(({ id }) => id !== "primary"),
  };
}
