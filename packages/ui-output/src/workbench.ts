import { defineSetup, inject } from "@harness/di";
import { UiPanelService } from "@harness/ui-panel";
import OutputPanel from "./panels/OutputPanel.vue";

export const useOutputPanel = defineSetup(() => {
  inject(UiPanelService).usePanel({
    id: "output",
    title: "Output",
    icon: "i-codicon-output",
    component: OutputPanel,
  });
});
