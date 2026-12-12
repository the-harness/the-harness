import { defineSetup, inject } from "@harness/di";
import { UiWorkbenchService } from "@harness/ui-workbench";
import OutputPanel from "./panels/OutputPanel.vue";

export const useOutputPanel = defineSetup(() => {
  inject(UiWorkbenchService).use({
    id: "harness.output",
    panels: [
      {
        id: "output",
        title: "Output",
        icon: "i-codicon-output",
        component: OutputPanel,
        location: "below",
        presentation: "view",
      },
    ],
  });
});
