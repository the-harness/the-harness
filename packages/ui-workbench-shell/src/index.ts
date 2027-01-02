import { defineSetup, inject } from "@harness/di";
import { UiSecondarySidebarService } from "@harness/ui-secondary-sidebar";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";

export const useWorkspaceSecondarySidebar = defineSetup(() => {
  const workspaceManager = inject(UiWorkspaceManagerService);
  const secondarySidebar = inject(UiSecondarySidebarService);
  workspaceManager.hooks.setup.use(({ scope }, next) => {
    scope.provide(secondarySidebar.childScope());
    next();
  });
});

export { default as WorkbenchShell } from "./WorkbenchShell.vue";
