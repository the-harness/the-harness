import { defineSetup, inject } from "@harness/di";
import { UiPrimarySidebarService } from "@harness/ui-primary-sidebar";

export const useSecondWorkbenchSetup = defineSetup(() => {
  inject(UiPrimarySidebarService).usePanel({
    id: "hmr-second",
    title: "Second",
    icon: "i-codicon-search",
    component: () => "second",
  });
});
