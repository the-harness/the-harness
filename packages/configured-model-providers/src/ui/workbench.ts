import { inject } from "@harness/di";
import { UiCommandsService } from "@harness/ui-commands";
import { ChatComposerToolbarLeftSlot } from "@harness/ui-composer";
import { UiSettingsService } from "@harness/ui-settings";
import ModelPickerSlot from "./ModelPickerSlot.vue";
import ModelProvidersPanel from "./ModelProvidersPanel.vue";
import ModelProvidersSetting from "./ModelProvidersSetting.vue";

export function useConfiguredModelProvidersWorkbench(): void {
  ChatComposerToolbarLeftSlot.use(ModelPickerSlot);
  const commands = inject(UiCommandsService);
  const settings = inject(UiSettingsService);
  settings.use(
    {
      id: "conversations",
      label: "Conversations",
      scope: "global",
      component: ModelProvidersSetting,
    },
    { before: settings.anchors.layout },
  );
  settings.use({
    id: "providers",
    label: "Model Providers",
    display: "full",
    search: "section",
    scope: "harness",
    component: ModelProvidersPanel,
  });
  commands.useCommand("manage-model-providers", () => settings.open("providers"), {
    title: "Manage Model Providers",
    icon: "i-codicon-server",
  });
}
