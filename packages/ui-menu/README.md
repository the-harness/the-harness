```ts
class Menu<C = void, G extends string = string> {
  constructor(definitions: Record<G, HookTerminal<C, readonly MenuItem[]>>); // Keys are group IDs, creating default groups in key order; each callback defines default items in the group
  readonly groups: Readonly<Record<G, MenuGroup<C>>>; // Stable group handles; preserves concrete key types, mapping is immutable
  use(handler: HookHandler<C, readonly MenuGroup<C>[]>): void; // Operates on groups only; requires active EffectScope, cleaned up with scope
  resolve(context: C): readonly ResolvedMenuGroup[]; // Resolved inside computed; submenus inherit context; filters hidden items, unknown variants, and empty groups
}

class MenuGroup<C = void> {
  constructor(id: string, defaults?: HookTerminal<C, readonly MenuItem[]>); // Create standalone group to add via Menu.use(); removing from menu does not destroy the group or its contributions
  readonly id: string;
  use(handler: HookHandler<C, readonly MenuItem[]>): void; // Operates on items within the group; next() includes built-in items; cleaned up with EffectScope
  resolve(context: C): readonly MenuItem[]; // Synchronously runs group hooks with constructor defaults as next() terminal
}

abstract class MenuItem extends ExtensibleVariants { // Extensible variant base class; built-in subclass extensions keep existing interaction; other variants are not rendered; menu instances are not serialized
  readonly id: string; // Unique within group; action path includes group id
  readonly label: string; // Display text, also used for keyboard typeahead and accessibility
  readonly icon?: string;
  readonly disabled?: boolean;
  readonly visible?: boolean;
}
interface MenuShortcut {
  readonly formatted: { readonly value: string };
}

class MenuAction extends MenuItem {
  constructor(props: VariantProps<MenuAction> & Pick<MenuAction, "run">); // Pass action closure via constructor; VariantProps itself excludes functions
  readonly type?: "action" | "checkbox" | "radio";
  readonly shortcut?: MenuShortcut;
  readonly checked?: boolean; // Controlled by caller; run updates business state
  readonly danger?: boolean;
  readonly run: () => void | Promise<void>; // Runs after closing menu and restoring focus; actions removed, disabled, or replaced while closing do not run
}
class MenuSubmenu<C = void> extends MenuItem {
  constructor(props: VariantProps<MenuSubmenu<C>>);
  readonly menu: Menu<C>; // Uses the same groups and per-group hooks
}
interface ResolvedMenuGroup {
  readonly id: string;
  readonly items: readonly ResolvedMenuItem[]; // Non-empty; component renders separators only between groups
}
interface ResolvedMenuItem {
  readonly item: MenuItem; // Preserves original variant instance
  readonly groups?: readonly ResolvedMenuGroup[]; // Resolved groups of submenu
}

const ActionMenu: Component<{
  groups: readonly ResolvedMenuGroup[];
  label: string;
  open?: boolean; // v-model:open
  restoreFocus?: boolean; // default true
  disabled?: boolean; // Disables trigger button and closes open menu
  side?: "top" | "right" | "bottom" | "left";
  align?: "start" | "center" | "end";
  onError?: (error: unknown) => void; // default reportError
}>; // Default slot is button content

const ContextMenu: Component<{
  groups: readonly ResolvedMenuGroup[];
  label: string;
  open?: boolean; // v-model:open
  restoreFocus?: boolean; // default true
  onError?: (error: unknown) => void; // default reportError
}>; // Optional default slot for single trigger element; supports right-click, long-press, Shift+F10, and ContextMenu key

interface ActionMenuHandle {
  focus(): void; // Focus menu trigger button
}

interface ContextMenuHandle {
  show(anchor: MouseEvent | HTMLElement, returnFocus?: HTMLElement): void; // Element anchor uses keyboard focus, MouseEvent uses pointer coordinates; empty menu does not intercept native menu
  close(): void;
}
```
