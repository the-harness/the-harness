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
  use(attachment: KeybindingAttachment, position?: HookPosition): HookAnchor; // 在当前 EffectScope 中挂载局部处理函数，随 Scope 自动卸载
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

class UiKeybindingsService {
  readonly bindings: ComputedRef<readonly ResolvedKeybinding[]>;
  readonly pendingChord: ShallowRef<string | undefined>;
  use<T extends Record<string, KeybindingDefinition>>(
    namespace: string,
    definitions: T,
    options?: UseKeybindingsOptions,
  ): { readonly [K in keyof T]: KeybindingHandle }; // 在当前 EffectScope 中批量注册具名快捷键，随 Scope 自动注销
  use(binding: AnonymousKeybinding, position?: HookPosition): HookAnchor; // 在当前 EffectScope 中注册局部匿名快捷键
  rebind(id: string, key: string): void;
  disable(id: string): void;
  reset(id: string): void;
  resetAll(): void;
  dispatch(event: KeyboardEvent, phase?: "capture" | "bubble"): boolean;
}
```
