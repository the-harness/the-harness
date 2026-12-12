import { defineSetup, inject } from "@harness/di";
import { UiProviderManagerService } from "@harness/provider-manager/ui";

export const useDeepSeekProviderEditor = defineSetup(() => {
  inject(UiProviderManagerService).use("deepseek", {
    baseUrlPlaceholder: "https://api.deepseek.com",
  });
});
