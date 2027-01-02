```ts
type KeybindingWhen = MaybeRefOrGetter<boolean>;

interface KeybindingAttachment {
  readonly target?: MaybeRefOrGetter<EventTarget | null | undefined>;
  readonly when?: KeybindingWhen;
  readonly allowInInput?: boolean;
  readonly capture?: boolean;
  readonly run: (event: KeyboardEvent) => void | boolean | Promise<void | boolean>;
}

interface KeybindingDefinition {
  readonly label: string;
  readonly category?: string;
  readonly key: string;
  readonly mac?: string;
  readonly win?: string;
  readonly linux?: string;
  readonly target?: MaybeRefOrGetter<EventTarget | null | undefined>;
  readonly when?: KeybindingWhen;
  readonly allowInInput?: boolean;
  readonly capture?: boolean;
  readonly run?: (event: KeyboardEvent) => void | boolean | Promise<void | boolean>;
}

interface KeybindingHandle {
  readonly id: string;
  readonly label: string;
  readonly category?: string;
  readonly defaultKey: string;
  readonly key: ComputedRef<string>;
  readonly formatted: ComputedRef<string>;
  readonly ariaKeyshortcuts: ComputedRef<string>;
  readonly isCustomized: ComputedRef<boolean>;
  readonly isDisabled: ComputedRef<boolean>;
  readonly conflicts: ComputedRef<readonly string[]>;
  use(attachment: KeybindingAttachment): void; // Attach local handler in current EffectScope; auto-unmounted with Scope
}

interface ResolvedKeybinding {
  readonly id: string;
  readonly label: string;
  readonly category?: string;
  readonly key: string;
  readonly defaultKey: string;
  readonly formatted: string;
  readonly ariaKeyshortcuts: string;
  readonly isCustomized: boolean;
  readonly isDisabled: boolean;
  readonly conflicts: readonly string[];
}

interface KeybindingsEditorShortcuts {
  readonly change: KeybindingHandle;
  readonly remove: KeybindingHandle;
}

function useKeybindingsEditorShortcuts(keybindings: UiKeybindingsService): KeybindingsEditorShortcuts; // Register editor shortcuts in setup layer
const useKeybindingsSettingsSection: () => void; // Register Keyboard Shortcuts settings section

// Required props shared by KeybindingsEditor and KeybindingsSettingsSection
interface KeybindingsEditorProps {
  readonly shortcuts: KeybindingsEditorShortcuts;
}

class UiKeybindingsService {
  readonly bindings: ComputedRef<readonly ResolvedKeybinding[]>;
  readonly pendingChord: ShallowRef<string | undefined>;
  use<T extends Record<string, KeybindingDefinition>>(
    namespace: string,
    definitions: T,
    options?: UseKeybindingsOptions,
  ): { readonly [K in keyof T]: KeybindingHandle }; // Batch-register named keybindings in current EffectScope; auto-unregisters with Scope
  use(binding: AnonymousKeybinding): void; // Register local anonymous keybinding in current EffectScope
  useSuspension(target: MaybeRefOrGetter<EventTarget | null | undefined>): void; // Suspend keybinding dispatch for target subtree and clear pending chord within current EffectScope, preserving native key events
  rebind(id: string, key: string): void;
  disable(id: string): void;
  reset(id: string): void;
  resetAll(): void;
  dispatch(event: KeyboardEvent, phase?: "capture" | "bubble"): boolean;
}
```
