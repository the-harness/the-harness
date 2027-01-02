import { defineSetup, inject } from "@harness/di";
import { UiPrimarySidebarService } from "@harness/ui-primary-sidebar";

export const useActivityWorkbenchSetup = defineSetup(() => {
  const primarySidebar = inject(UiPrimarySidebarService);
  primarySidebar.usePanel({
    id: "hmr-activity",
    title: "Activity v1",
    icon: "i-codicon-beaker",
    component: () => "activity",
  });
});
