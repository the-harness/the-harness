import { defineSetup, inject } from "@harness/di";
import { UiSettingsService } from "@harness/ui-settings";
import { h } from "vue";
import KeybindingsEditor from "./KeybindingsEditor.vue";
import KeybindingsSettingsSection from "./KeybindingsSettingsSection.vue";
import { useKeybindingsEditorShortcuts, type KeybindingsEditorShortcuts } from "./editorShortcuts.ts";
import { UiKeybindingsService } from "./service.ts";

export { KeybindingsEditor, KeybindingsSettingsSection, useKeybindingsEditorShortcuts };
export type { KeybindingsEditorShortcuts };

export const useKeybindingsSettingsSection = defineSetup(() => {
  const shortcuts = useKeybindingsEditorShortcuts(inject(UiKeybindingsService));
  inject(UiSettingsService).use({
    id: "keybindings",
    label: "Keyboard Shortcuts",
    display: "full",
    search: "section",
    component: () => h(KeybindingsSettingsSection, { shortcuts }),
  });
});
