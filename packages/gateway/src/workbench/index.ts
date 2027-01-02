import { defineSetup, inject } from "@harness/di";
import { UiSettingsService } from "@harness/ui-settings";
import { UiStatusBarService } from "@harness/ui-status-bar";
import { computed, defineAsyncComponent } from "vue";
import { UiGatewayService } from "../ui/index.ts";
import ConnectionStatus from "./ConnectionStatus.vue";

const HarnessesSettingsSectionAsync = defineAsyncComponent(
  () => import("./HarnessesSettingsSection.vue"),
);

export { default as ConnectionStatus } from "./ConnectionStatus.vue";
export { default as HarnessesSettingsSection } from "./HarnessesSettingsSection.vue";

export const useGatewaySettingsHost = defineSetup(() => {
  const gateway = inject(UiGatewayService);
  inject(UiSettingsService).useHarnessHost({
    harnesses: computed(() =>
      gateway.harnesses.value.map((item) => ({
        harnessId: item.harnessId,
        name: item.name,
        location: item.location,
        connected: item.status === "connected",
      })),
    ),
    defaultHarnessId: gateway.defaultHarnessId,
    scope: (harnessId) => gateway.scope(harnessId),
  });
});

export const useHarnessesSettingsSection = defineSetup(() => {
  inject(UiSettingsService).use({
    id: "harnesses",
    label: "Harnesses",
    display: "full",
    search: "section",
    scope: "global",
    component: HarnessesSettingsSectionAsync,
  });
});

export const useConnectionStatusBar = defineSetup(() => {
  inject(UiStatusBarService).useItem({
    id: "core:harness-connection",
    name: "Harness Connection",
    alignment: "left",
    priority: 1000,
    component: ConnectionStatus,
  });
});
