import { UiPanelService } from "@harness/ui-panel";
import { UiPrimarySidebarService } from "@harness/ui-primary-sidebar";
import { UiSecondarySidebarService } from "@harness/ui-secondary-sidebar";

export { Scope } from "@harness/di";
export { UiCommandsService } from "@harness/ui-commands";
export { UiSecondarySidebarService } from "@harness/ui-secondary-sidebar";
export { UiStorageService } from "@harness/ui-storage";
export { effectScope, watch } from "vue";

export const workbenchServices = [
  UiPrimarySidebarService,
  UiSecondarySidebarService,
  UiPanelService,
] as const;
