import { defineSetup, inject } from "@harness/di";
import { UiWorkbenchService, ViewProgressSlot } from "@harness/ui-workbench";
import { createTerminalPanelContribution } from "./panel.ts";
import TerminalHeaderTitle from "./TerminalHeaderTitle.vue";

export const useTerminalHeaderTitleSlot = defineSetup(() => {
  ViewProgressSlot.use(TerminalHeaderTitle);
});

export const useTerminalPanel = defineSetup(() => {
  inject(UiWorkbenchService).use(createTerminalPanelContribution());
});
