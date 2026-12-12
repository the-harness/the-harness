import { defineSetup, inject } from "@harness/di";
import { UiWorkbenchService } from "@harness/ui-workbench";

export const useFirstWorkbenchSetup = defineSetup(() => {
  inject(UiWorkbenchService).use({
    id: "hmr.first",
    panels: [
      {
        id: "hmr-first",
        title: "First v1",
        icon: "i-codicon-eye",
        location: "left",
        presentation: "view",
        component: () => "first",
      },
    ],
  });
});
