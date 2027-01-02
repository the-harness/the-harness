import { defineSetup, inject } from "@harness/di";
import { UiCommandsService } from "@harness/ui-commands";
import { UiSettingsService } from "@harness/ui-settings";
import AcpAgentsPanel from "./AcpAgentsPanel.vue";

export const useAcpAgentsSettingsPanel = defineSetup(() => {
  inject(UiSettingsService).use({
    id: "acp-agents",
    label: "ACP Agents",
    display: "full",
    search: "section",
    scope: "harness",
    component: AcpAgentsPanel,
  });
});

export const useManageAcpAgentsCommand = defineSetup(() => {
  const settings = inject(UiSettingsService);
  inject(UiCommandsService).useCommand("manage-acp-agents", () => settings.open("acp-agents"), {
    title: "Manage ACP Agents",
    icon: "i-codicon-plug",
  });
});
