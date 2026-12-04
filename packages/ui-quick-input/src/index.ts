import { computed, onScopeDispose, shallowRef, shallowReactive, type ComputedRef } from "vue";

export interface QuickPickItem {
  readonly label: string;
  readonly description?: string;
  readonly detail?: string;
  readonly picked?: boolean;
  readonly separator?: boolean;
  readonly alwaysShow?: boolean;
  readonly buttons?: readonly PickerButton[];
}

export interface PickerButton {
  readonly icon: string;
  readonly tooltip?: string;
}

export interface PickerState<T extends QuickPickItem> {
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

export interface PickerCallbacks<T extends QuickPickItem> {
  readonly onValueChange?: (value: string) => void;
  readonly onActiveChange?: (items: readonly T[]) => void;
  readonly onSelectionChange?: (items: readonly T[]) => void;
  readonly onAccept?: () => void;
  readonly onHide?: () => void;
  readonly onButton?: (button: PickerButton) => void;
  readonly onItemButton?: (item: T, button: PickerButton) => void;
}

export interface PickerController<T extends QuickPickItem> {
  readonly state: Readonly<PickerState<T>>;
  update(patch: Partial<PickerState<T>>): void;
  show(): void;
  hide(): void;
  dispose(): void;
}

interface PickerInteraction {
  value(value: string): void;
  active(items: readonly QuickPickItem[]): void;
  selection(items: readonly QuickPickItem[]): void;
  accept(): void;
  button(button: PickerButton): void;
  itemButton(item: QuickPickItem, button: PickerButton): void;
}

export interface QuickPickOptions {
  readonly title?: string;
  readonly placeHolder?: string;
  readonly ignoreFocusOut?: boolean;
  readonly matchOnDescription?: boolean;
  readonly matchOnDetail?: boolean;
}

export interface InputBoxOptions {
  readonly title?: string;
  readonly prompt?: string;
  readonly placeHolder?: string;
  readonly value?: string;
  readonly password?: boolean;
  readonly validateInput?: (value: string) => InputValidation | PromiseLike<InputValidation>;
  readonly validateOnChange?: boolean;
}

export type InputValidation =
  | string
  | { message: string; severity: "info" | "warning" | "error" }
  | undefined;

export interface TextInputAction {
  readonly icon: string;
  readonly tooltip?: string;
  readonly placement?: "header" | "after-field" | "in-field";
}

export interface TextInputState {
  readonly value: string;
  readonly title?: string;
  readonly placeholder?: string;
  readonly prompt?: string;
  readonly selection?: readonly [number, number];
  readonly validation?: InputValidation;
  readonly actions: readonly TextInputAction[];
  readonly ignoreFocusOut: boolean;
  readonly enabled: boolean;
  readonly busy: boolean;
  readonly password: boolean;
}

export interface TextInputCallbacks {
  readonly onValueChange?: (value: string) => void;
  readonly onAccept?: (value: string) => void;
  readonly onHide?: () => void;
  readonly onAction?: (action: TextInputAction) => void;
}

export interface TextInputController {
  readonly state: Readonly<TextInputState>;
  update(patch: Partial<TextInputState>): void;
  show(): void;
  hide(): void;
  dispose(): void;
}

interface TextInputInteraction {
  value(value: string): void;
  accept(): void;
  action(action: TextInputAction): void;
}

export type QuickInputRequest =
  | {
      readonly kind: "pick";
      readonly items: readonly QuickPickItem[];
      readonly options?: QuickPickOptions;
      readonly multiple?: boolean;
      readonly picker?: { readonly state: PickerState<QuickPickItem>; readonly interaction: PickerInteraction };
    }
  | {
      readonly kind: "input";
      readonly options?: InputBoxOptions;
      readonly textInput?: { readonly state: TextInputState; readonly selectionRevision: number; readonly interaction: TextInputInteraction };
    };

interface ActiveInput {
  readonly request: QuickInputRequest;
  resolve(value: unknown): void;
}

export class UiQuickInputService {
  private readonly active = shallowRef<ActiveInput>();
  private disposed = false;
  readonly activeRequest: ComputedRef<QuickInputRequest | null> = computed(
    () => this.active.value?.request ?? null,
  );

  constructor() {
    onScopeDispose(() => {
      this.disposed = true;
      this.cancelActive();
    });
  }

  createPicker<T extends QuickPickItem>(
    initial: Partial<PickerState<T>> = {},
    callbacks: PickerCallbacks<T> = {},
  ): PickerController<T> {
    const snapshot = (patch: Partial<PickerState<T>>): Partial<PickerState<T>> => ({
      ...patch,
      ...(patch.items && { items: Object.freeze([...patch.items]) }),
      ...(patch.activeItems && { activeItems: Object.freeze([...patch.activeItems]) }),
      ...(patch.selectedItems && { selectedItems: Object.freeze([...patch.selectedItems]) }),
      ...(patch.buttons && { buttons: Object.freeze([...patch.buttons]) }),
    });
    const state = shallowReactive<PickerState<T>>({
      items: [], value: "", busy: false, enabled: true, multiple: false,
      ignoreFocusOut: false, matchDescription: false, matchDetail: false,
      activeItems: [], selectedItems: [], buttons: [], ...snapshot(initial),
    });
    let disposed = false;
    let visible = false;
    const update = (patch: Partial<PickerState<T>>) => {
      if (disposed) return;
      Object.assign(state, snapshot(patch));
      if (patch.items || patch.activeItems || patch.selectedItems) {
        Object.assign(state, {
          activeItems: Object.freeze(state.activeItems.filter(item => state.items.includes(item) && !item.separator)),
          selectedItems: Object.freeze(state.selectedItems.filter(item => state.items.includes(item) && !item.separator)),
        });
      }
    };
    const request: Extract<QuickInputRequest, { kind: "pick" }> = {
      kind: "pick",
      get items() { return state.items; },
      get multiple() { return state.multiple; },
      get options() { return {
        title: state.title, placeHolder: state.placeholder, ignoreFocusOut: state.ignoreFocusOut,
        matchOnDescription: state.matchDescription, matchOnDetail: state.matchDetail,
      }; },
      picker: {
        state,
        interaction: {
          value: (value) => {
            if (!canInteract()) return;
            update({ value });
            callbacks.onValueChange?.(value);
          },
          active: (items) => {
            if (!canInteract()) return;
            update({ activeItems: items as readonly T[] });
            callbacks.onActiveChange?.(state.activeItems);
          },
          selection: (items) => {
            if (!canInteract()) return;
            update({ selectedItems: items as readonly T[] });
            callbacks.onSelectionChange?.(state.selectedItems);
          },
          accept: () => {
            if (canInteract()) callbacks.onAccept?.();
          },
          button: (button) => {
            if (canInteract() && state.buttons.includes(button)) callbacks.onButton?.(button);
          },
          itemButton: (item, button) => {
            if (canInteract() && state.items.includes(item as T) && item.buttons?.includes(button)) {
              callbacks.onItemButton?.(item as T, button);
            }
          },
        },
      },
    };
    const canInteract = () =>
      !disposed && visible && this.active.value?.request === request && state.enabled;

    const hide = () => {
      if (!visible) return;
      visible = false;
      if (this.active.value?.request === request) this.active.value = undefined;
      callbacks.onHide?.();
    };
    return {
      state, update,
      show: () => {
        if (disposed || this.disposed || visible) return;
        const previous = this.active.value;
        visible = true;
        this.active.value = { request, resolve: hide };
        previous?.resolve(undefined);
      },
      hide,
      dispose() { disposed = true; hide(); },
    };
  }

  createTextInput(
    initial: Partial<TextInputState> = {},
    callbacks: TextInputCallbacks = {},
  ): TextInputController {
    const snapshot = (patch: Partial<TextInputState>): Partial<TextInputState> => ({
      ...patch,
      ...(patch.actions && { actions: Object.freeze([...patch.actions]) }),
      ...(patch.selection && { selection: Object.freeze([...patch.selection]) as readonly [number, number] }),
      ...(patch.validation && typeof patch.validation === "object" && { validation: Object.freeze({ ...patch.validation }) }),
    });
    const state = shallowReactive<TextInputState>({
      value: "", actions: [], ignoreFocusOut: false, enabled: true, busy: false, password: false,
      ...snapshot(initial),
    });
    let disposed = false;
    let visible = false;
    const selectionRevision = shallowRef(0);
    const update = (patch: Partial<TextInputState>) => {
      if (disposed) return;
      const selectionChanged = "selection" in patch;
      const valueChanged = patch.value !== undefined && patch.value !== state.value;
      Object.assign(state, snapshot(patch));
      if (selectionChanged || valueChanged) selectionRevision.value++;
    };
    const request: Extract<QuickInputRequest, { kind: "input" }> = {
      kind: "input",
      get options() { return {
        title: state.title, placeHolder: state.placeholder, prompt: state.prompt, password: state.password,
      }; },
      textInput: {
        state,
        get selectionRevision() { return selectionRevision.value; },
        interaction: {
          value: value => {
            if (!canInteract() || state.value === value) return;
            Object.assign(state, { value });
            callbacks.onValueChange?.(value);
          },
          accept: () => {
            if (!canInteract()) return;
            const validation = state.validation;
            if (typeof validation === "string" ? !!validation : validation?.severity === "error") return;
            callbacks.onAccept?.(state.value);
          },
          action: action => {
            if (canInteract() && state.actions.includes(action)) callbacks.onAction?.(action);
          },
        },
      },
    };
    const canInteract = () =>
      !disposed && visible && this.active.value?.request === request && state.enabled;
    const hide = () => {
      if (!visible) return;
      visible = false;
      if (this.active.value?.request === request) this.active.value = undefined;
      callbacks.onHide?.();
    };
    return {
      state, update,
      show: () => {
        if (disposed || this.disposed || visible) return;
        const previous = this.active.value;
        visible = true;
        this.active.value = { request, resolve: hide };
        previous?.resolve(undefined);
      },
      hide,
      dispose() { disposed = true; hide(); },
    };
  }

  showQuickPick<T extends QuickPickItem>(
    items: readonly T[],
    options?: QuickPickOptions,
  ): Promise<T | undefined> {
    return this.show<T>({ kind: "pick", items: Object.freeze([...items]), options });
  }

  showQuickPickMany<T extends QuickPickItem>(
    items: readonly T[],
    options?: QuickPickOptions,
  ): Promise<T[] | undefined> {
    return this.show<T[]>({
      kind: "pick",
      items: Object.freeze([...items]),
      options,
      multiple: true,
    });
  }

  showInputBox(options?: InputBoxOptions): Promise<string | undefined> {
    return this.show<string>({ kind: "input", options });
  }

  resolveActive(value: unknown): void {
    const current = this.active.value;
    try {
      this.active.value = undefined;
    } finally {
      current?.resolve(value);
    }
  }

  cancelActive(): void {
    this.resolveActive(undefined);
  }

  private show<T>(request: QuickInputRequest): Promise<T | undefined> {
    if (this.disposed) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      const previous = this.active.value;
      this.active.value = {
        request,
        resolve: (value) => resolve(value as T | undefined),
      };
      previous?.resolve(undefined);
    });
  }
}

export { default as QuickInputModal } from "./components/QuickInputModal.vue";
