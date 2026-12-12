import { defineAsyncComponent } from "vue";

export {
  AppearanceSettingsSlot,
  UiSettingsService,
  type ResolvedSettingsSection,
  type SettingsCategory,
  type SettingsHarnessHost,
  type SettingsScope,
  type SettingsSectionDefinition,
  type SettingsTargetHarness,
} from "./service.ts";

export const LayoutSettingsSection = defineAsyncComponent(
  () => import("./panels/LayoutSettingsSection.vue"),
);
export const SettingsPanel = defineAsyncComponent(() => import("./panels/SettingsPanel.vue"));
