import { defineSetup, inject } from "@harness/di";
import { ViewProgressSlot } from "@harness/ui-components-view";
import { UiPanelService } from "@harness/ui-panel";
import { createTerminalPanelContribution } from "./panel.ts";
import TerminalHeaderTitle from "./TerminalHeaderTitle.vue";

export const useTerminalHeaderTitleSlot = defineSetup(() => {
  ViewProgressSlot.use(TerminalHeaderTitle);
});

export const useTerminalPanel = defineSetup(() => {
  inject(UiPanelService).usePanel(createTerminalPanelContribution());
});
