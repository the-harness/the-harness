import { UiExtensionsService } from "@harness/ui-extensions";
import { Menu, MenuAction, MenuSubmenu } from "@harness/ui-menu";
import { UiSettingsService } from "@harness/ui-settings";
import { UiTabsService } from "@harness/ui-workbench";
import { KimiMarketplaceDetailsTab } from "../../../packages/kimi-plugins/src/ui/marketplace-tab.ts";
import { appScope } from "./app-scope.ts";

export function openMarketplace() {
  appScope().get(UiTabsService).open(KimiMarketplaceDetailsTab.create({ entryId: "audit", displayName: "Audit Extension" }));
}

export function openSettings() { appScope().get(UiSettingsService).open("extensions"); }

export function failingActions() {
  const scope = appScope();
  scope.run(() => {
    const plugins = scope.get(UiExtensionsService);
    const failure = () => { throw new Error("Extension inspection failed"); };
    plugins.menu.groups.primary.use((_context, next) => [
      new MenuAction({ id: "inspect", label: "Inspect Extension", run: failure }), ...next(),
    ]);
    plugins.menu.groups.manage.use((_context, next) => [
      new MenuSubmenu({ id: "tools", label: "Extension Tools", menu: new Menu({
        actions: () => [new MenuAction({ id: "inspect-nested", label: "Inspect Nested Extension", run: failure })],
      }) }), ...next(),
    ]);
  });
}
