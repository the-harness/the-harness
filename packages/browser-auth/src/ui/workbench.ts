import { BrowserTabBannerSlot, BrowserTabToolbarSlot } from "@harness/browser-proxy/workbench";
import { defineSetup, inject } from "@harness/di";
import { UiCommandsService } from "@harness/ui-commands";
import { UiSettingsService } from "@harness/ui-settings";
import BrowserAuthSettings from "./BrowserAuthSettings.vue";
import BrowserAuthToolbarButton from "./BrowserAuthToolbarButton.vue";
import BrowserAutofillBanner from "./BrowserAutofillBanner.vue";
import { browserAccountsTab } from "./dialog-state.ts";

export const useBrowserAuthWorkbench = defineSetup(() => {
  const settings = inject(UiSettingsService);

  BrowserTabToolbarSlot.use(BrowserAuthToolbarButton);
  BrowserTabBannerSlot.use(BrowserAutofillBanner);

  settings.use({
    id: "browser-accounts",
    label: "Browser Accounts",
    scope: "harness",
    display: "full",
    search: "section",
    component: BrowserAuthSettings,
  });

  inject(UiCommandsService).useCommand(
    "browser.importChrome",
    () => {
      browserAccountsTab.value = "import";
      settings.open("browser-accounts");
    },
    {
      title: "Browser: Import Chrome Session",
      icon: "i-codicon-key",
    },
  );
});
