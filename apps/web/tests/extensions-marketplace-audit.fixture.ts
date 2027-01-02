import { UiExtensionsService } from "@harness/extensions/ui";
import { Menu, MenuAction, MenuSubmenu } from "@harness/ui-menu";
import { UiTabsService } from "@harness/ui-tabs";
import { KimiMarketplaceDetailsTab } from "../../../packages/kimi-plugins/src/ui/marketplace-tab.ts";
import { appScope } from "./app-scope.ts";

let calls = 0;
export function installMenus() {
  const scope = appScope();
  scope.run(() => {
    const plugins = scope.get(UiExtensionsService);
    const submenu = (id: string, label: string) => MenuSubmenu.create({ id, label, menu: new Menu({
      actions: () => [MenuAction.create({ id: "inspect", label: "Inspect Extension", run: () => { calls++; } })],
    }) });
    plugins.menu.groups.primary.use((_context, next) => [submenu("primary-tools", "Primary Tools"), ...next()]);
    plugins.menu.groups.manage.use((_context, next) => [submenu("manage-tools", "Manage Tools"), ...next()]);
  });
}
export function openMarketplace() {
  appScope().get(UiTabsService).open(KimiMarketplaceDetailsTab.create({ entryId: "audit", displayName: "Audit Extension" }));
}
export function callCount() { return calls; }
