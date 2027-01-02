import { defineSetup, inject } from "@harness/di";
import { UiPrimarySidebarService } from "@harness/ui-primary-sidebar";

export const useFirstWorkbenchSetup = defineSetup(() => {
  inject(UiPrimarySidebarService).usePanel({
    id: "hmr-first",
    title: "First v1",
    icon: "i-codicon-eye",
    component: () => "first",
  });
});
