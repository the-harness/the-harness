import { defineSetup, inject } from "@harness/di";
import { UiPrimarySidebarService } from "@harness/ui-primary-sidebar";

export const useActivityWorkbenchSetup = defineSetup(() => {
  const primarySidebar = inject(UiPrimarySidebarService);
  primarySidebar.useActivity({
    id: "hmr-activity",
    title: "Activity v1",
    icon: "i-codicon-beaker",
  });
  primarySidebar.useSection({
    id: "hmr-activity-section",
    panelId: "hmr-activity",
    title: "Section v1",
    component: () => "activity",
  });
});
