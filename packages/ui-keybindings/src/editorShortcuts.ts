/* UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; component: KeybindingsEditor. Adaptation: assembly-owned definitions shared across editor instances. */
import type { KeybindingHandle, UiKeybindingsService } from "./service.ts";

export interface KeybindingsEditorShortcuts {
  readonly change: KeybindingHandle;
  readonly remove: KeybindingHandle;
}

export function useKeybindingsEditorShortcuts(keybindings: UiKeybindingsService): KeybindingsEditorShortcuts {
  return keybindings.use("keybindingsEditor", {
    change: { label: "Change Keybinding", key: "Enter" },
    remove: { label: "Remove Keybinding", key: "Delete" },
  }, { category: "Keyboard Shortcuts" });
}
