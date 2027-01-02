import { defineSetup, inject } from "@harness/di";
import { UiSettingsService } from "@harness/ui-settings";
import TelemetrySettingsSection from "./TelemetrySettingsSection.vue";

export const useTelemetrySettings = defineSetup(() => {
  inject(UiSettingsService).use({
    id: "privacy",
    label: "Privacy & Telemetry",
    display: "inline",
    component: TelemetrySettingsSection,
  });
});
