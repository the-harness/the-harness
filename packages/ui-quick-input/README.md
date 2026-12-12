```ts
interface QuickPickItem {
  readonly label: string;
  readonly description?: string;
  readonly detail?: string;
  readonly picked?: boolean;
  readonly separator?: boolean;
  readonly alwaysShow?: boolean;
  readonly buttons?: readonly PickerButton[];
}

interface PickerButton {
  readonly icon: string;
  readonly tooltip?: string;
}

interface PickerState<T extends QuickPickItem> {
  readonly items: readonly T[];
  readonly value: string;
  readonly title?: string;
  readonly placeholder?: string;
  readonly busy: boolean;
  readonly enabled: boolean;
  readonly multiple: boolean;
  readonly ignoreFocusOut: boolean;
  readonly matchDescription: boolean;
  readonly matchDetail: boolean;
  readonly activeItems: readonly T[];
  readonly selectedItems: readonly T[];
  readonly buttons: readonly PickerButton[];
}

interface PickerCallbacks<T extends QuickPickItem> {
  readonly onValueChange?: (value: string) => void;
  readonly onActiveChange?: (items: readonly T[]) => void;
  readonly onSelectionChange?: (items: readonly T[]) => void;
  readonly onAccept?: () => void;
  readonly onHide?: () => void;
  readonly onButton?: (button: PickerButton) => void;
  readonly onItemButton?: (item: T, button: PickerButton) => void;
}

interface PickerController<T extends QuickPickItem> {
  readonly state: Readonly<PickerState<T>>;
  update(patch: Partial<PickerState<T>>): void;
  show(): void;
  hide(): void;
  dispose(): void;
}

interface QuickPickOptions {
  readonly title?: string;
  readonly placeHolder?: string;
  readonly ignoreFocusOut?: boolean; // Explicitly keep the pick open or dismiss it when focus leaves.
  readonly matchOnDescription?: boolean;
  readonly matchOnDetail?: boolean;
}

type InputValidation =
  | string
  | { message: string; severity: "info" | "warning" | "error" }
  | undefined;

interface InputBoxOptions {
  readonly title?: string;
  readonly prompt?: string;
  readonly placeHolder?: string;
  readonly value?: string;
  readonly password?: boolean;
  readonly validateInput?: (value: string) => InputValidation | PromiseLike<InputValidation>;
  readonly validateOnChange?: boolean;
}

interface TextInputAction {
  readonly icon: string; // CSS icon class.
  readonly tooltip?: string;
  readonly placement?: "header" | "after-field" | "in-field";
}

interface TextInputState {
  readonly value: string;
  readonly title?: string;
  readonly placeholder?: string;
  readonly prompt?: string;
  readonly selection?: readonly [number, number]; // Explicit updates reapply the range; user selection is not written back.
  readonly validation?: InputValidation;
  readonly actions: readonly TextInputAction[];
  readonly ignoreFocusOut: boolean;
  readonly enabled: boolean;
  readonly busy: boolean;
  readonly password: boolean;
}

interface TextInputCallbacks {
  readonly onValueChange?: (value: string) => void;
  readonly onAccept?: (value: string) => void;
  readonly onHide?: () => void;
  readonly onAction?: (action: TextInputAction) => void;
}

interface TextInputController {
  readonly state: Readonly<TextInputState>;
  update(patch: Partial<TextInputState>): void;
  show(): void;
  hide(): void;
  dispose(): void;
}

class UiQuickInputService {
  createTextInput(initial?: Partial<TextInputState>, callbacks?: TextInputCallbacks): TextInputController; // Acceptance retains the live input until the caller hides it.
  createPicker<T extends QuickPickItem>(initial?: Partial<PickerState<T>>, callbacks?: PickerCallbacks<T>): PickerController<T>; // Live updates retain request identity; acceptance leaves closing to the caller.
  readonly activeRequest: ComputedRef<QuickInputRequest | null>; // Read-only reactive view of active request
  // Both pickers freeze item order and membership on open and return the original item objects.
  showQuickPick<T extends QuickPickItem>(
    items: readonly T[],
    options?: QuickPickOptions,
  ): Promise<T | undefined>;
  showQuickPickMany<T extends QuickPickItem>(
    items: readonly T[],
    options?: QuickPickOptions,
  ): Promise<T[] | undefined>;
  showInputBox(options?: InputBoxOptions): Promise<string | undefined>;
  resolveActive(value: unknown): void;
  cancelActive(): void;
}
```
