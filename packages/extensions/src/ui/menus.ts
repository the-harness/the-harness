import { Menu, MenuAction } from "@harness/ui-menu";
import type { ExtensionInfo } from "../types.ts";
import type { UiExtensionsService } from "./service.ts";

export interface ExtensionMenuContext {
  readonly extension: ExtensionInfo;
}

export function createExtensionMenu(extensions: UiExtensionsService) {
  return new Menu({
    primary: ({ extension }: ExtensionMenuContext) => [
      MenuAction.create({
        id: "retry", label: "Retry", visible: extension.state === "failed",
        disabled: extensions.isManaging(extension.id),
        run: () => extension.enabled ? extensions.refresh(extension.id) : extensions.enable(extension.id),
      }),
    ],
    manage: ({ extension }: ExtensionMenuContext) => {
      const disabled = extension.state === "loading" || extensions.isManaging(extension.id);
      return [
        MenuAction.create({
          id: extension.enabled ? "disable" : "enable", label: extension.enabled ? "Disable" : "Enable", disabled,
          run: () => extension.enabled ? extensions.disable(extension.id) : extensions.enable(extension.id),
        }),
        MenuAction.create({ id: "uninstall", label: "Uninstall", disabled, run: () => extensions.uninstall(extension.id) }),
      ];
    },
  });
}

export function createTitleMenu() {
  return new Menu<void, "install" | "actions">({ install: () => [], actions: () => [] });
}

export function actionTooltip(item: MenuAction): string {
  const withMeta = item as MenuAction & { readonly tooltip?: string; readonly description?: string };
  return withMeta.tooltip || withMeta.description || item.label;
}

export function resolveExtensionMenu(extensions: UiExtensionsService, extension: ExtensionInfo) {
  const groups = extensions.menu.resolve({ extension });
  return {
    primary: groups.filter(({ id }) => id === "primary").flatMap(({ items }) =>
      items.flatMap(({ item }) => item instanceof MenuAction ? [item] : [])),
    manage: groups.flatMap((group) => {
      if (group.id !== "primary") return [group];
      const items = group.items.filter(({ item }) => !(item instanceof MenuAction));
      return items.length ? [{ ...group, items }] : [];
    }),
  };
}
