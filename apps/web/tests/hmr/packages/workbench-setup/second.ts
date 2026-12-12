import { defineSetup, inject } from "@harness/di";
import { UiWorkbenchService } from "@harness/ui-workbench";

export const useSecondWorkbenchSetup = defineSetup(() => {
  inject(UiWorkbenchService).use({
    id: "hmr.second",
    panels: [
      {
        id: "hmr-second",
        title: "Second",
        icon: "i-codicon-search",
        location: "left",
        presentation: "view",
        component: () => "second",
      },
    ],
  });
});
