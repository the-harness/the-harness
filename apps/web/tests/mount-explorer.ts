import type { Scope } from "@harness/di";
import { provideScope, ScopeProvider } from "@harness/ui-di";
import { FilesPanel, UiExplorerService } from "@harness/ui-explorer";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import { createApp, h, KeepAlive, type Component } from "vue";

export async function mountExplorerPanel(
  root: Scope,
  options: {
    container?: HTMLElement;
    host?: Component;
    setup?: (explorer: UiExplorerService) => void;
  } = {},
) {
  const manager = root.get(UiWorkspaceManagerService);
  const { setup } = options;
  for (const { id } of manager.workspaces.value) {
    const scope = manager.scope(id);
    scope.provide(UiExplorerService);
    await scope.ready();
    if (setup) scope.setup(() => setup(scope.get(UiExplorerService)));
  }
  createApp({
    setup() {
      provideScope(root);
      return () => {
        const scope = manager.scope();
        return [
          h(KeepAlive, () => h(ScopeProvider, { key: scope.id, scope }, () => h(FilesPanel))),
          options.host ? h(options.host) : null,
        ];
      };
    },
  }).mount(options.container ?? "#app");
}
