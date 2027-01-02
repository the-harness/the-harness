/* UI reference skill: vscode-ui; revision: 4378eb0b965339a354d357fcb5ae33d2e10bf20e; component: KeybindingsEditor. Adaptation: assembly-owned definitions shared across editor instances. */
import { effectScope, onScopeDispose } from "vue";
import type { KeybindingHandle, UiKeybindingsService } from "./service.ts";

export interface KeybindingsEditorShortcuts {
  readonly change: KeybindingHandle;
  readonly remove: KeybindingHandle;
}

const sharedShortcuts = new WeakMap<
  UiKeybindingsService,
  { shortcuts: KeybindingsEditorShortcuts; refs: number; stop: () => void }
>();

export function useKeybindingsEditorShortcuts(
  keybindings: UiKeybindingsService,
): KeybindingsEditorShortcuts {
  let entry = sharedShortcuts.get(keybindings);
  if (!entry) {
    const scope = effectScope(true);
    const shortcuts = scope.run(() =>
      keybindings.use(
        "keybindingsEditor",
        {
          change: { label: "Change Keybinding", key: "Enter" },
          remove: { label: "Remove Keybinding", key: "Delete" },
        },
        { category: "Keyboard Shortcuts" },
      ),
    )!;
    entry = { shortcuts, refs: 0, stop: () => scope.stop() };
    sharedShortcuts.set(keybindings, entry);
  }
  entry.refs++;
  const current = entry;
  onScopeDispose(() => {
    current.refs--;
    if (current.refs === 0) {
      if (sharedShortcuts.get(keybindings) === current) {
        sharedShortcuts.delete(keybindings);
      }
      current.stop();
    }
  });
  return current.shortcuts;
}
