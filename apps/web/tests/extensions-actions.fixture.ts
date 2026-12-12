import { UiExtensionsService } from "@harness/ui-extensions";
import { Menu, MenuAction, MenuSubmenu } from "@harness/ui-menu";
import { appScope } from "./app-scope.ts";

let calls = 0;
export const updateLabel = `Update to 2.0.0+${"release".repeat(24)}`;
export function installActions(): void {
  const scope = appScope();
  scope.run(() => {
    const extensions = scope.get(UiExtensionsService);
    extensions.menu.groups.primary.use((_context, next) => [
      new MenuAction({ id: "long-update", label: updateLabel, run: () => { calls += 1; } }), ...next(),
    ]);
    extensions.menu.groups.manage.use((_context, next) => [
      new MenuSubmenu({ id: "tools", label: "Workspace Tools", menu: new Menu({
        tools: () => [new MenuAction({ id: "inspect", label: "Inspect Extension", run: () => { calls += 1; } })],
      }) }), ...next(),
    ]);
  });
}
export function callCount(): number { return calls; }
