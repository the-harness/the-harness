import { inject } from "@harness/di";
import { UiCommandsService } from "@harness/ui-commands";
import { ChatComposerToolbarLeftSlot } from "@harness/ui-composer";
import { UiSettingsService } from "@harness/ui-settings";
import AcpAgentsPanel from "./AcpAgentsPanel.vue";
import AcpModePicker from "./AcpModePicker.vue";

export function useConfiguredAcpAgentsWorkbench(): void {
  ChatComposerToolbarLeftSlot.use(AcpModePicker);
  const commands = inject(UiCommandsService);
  const settings = inject(UiSettingsService);
  settings.use({
    id: "acp-agents",
    label: "ACP Agents",
    display: "full",
    search: "section",
    scope: "harness",
    component: AcpAgentsPanel,
  });
  commands.useCommand("manage-acp-agents", () => settings.open("acp-agents"), {
    title: "Manage ACP Agents",
    icon: "i-codicon-plug",
  });
}
