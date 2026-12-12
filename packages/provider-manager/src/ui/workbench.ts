import { defineSetup, inject } from "@harness/di";
import { UiCommandsService } from "@harness/ui-commands";
import { UiSettingsService } from "@harness/ui-settings";
import ModelProvidersPanel from "./ModelProvidersPanel.vue";

export const useProviderManagerPanel = defineSetup(() => {
  inject(UiSettingsService).use({
    id: "providers",
    label: "Model Providers",
    display: "full",
    search: "section",
    scope: "harness",
    component: ModelProvidersPanel,
  });
});

export const useManageProvidersCommand = defineSetup(() => {
  const settings = inject(UiSettingsService);
  inject(UiCommandsService).useCommand("manage-model-providers", () => settings.open("providers"), {
    title: "Manage Model Providers",
    icon: "i-codicon-server",
  });
});
