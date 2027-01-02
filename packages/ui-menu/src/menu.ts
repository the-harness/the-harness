import { HookSlot, type HookHandler, type HookTerminal } from "@harness/hooks";
import { ExtensibleVariants, variant } from "@harness/variants";
import { getCurrentScope } from "reactivity";
import { z } from "zod";

/** Extensible: subclasses of built-in items retain their menu behavior. */
export abstract class MenuItem extends ExtensibleVariants.withFields({
  id: z.string(),
  label: z.string(),
  icon: z.string().optional(),
  disabled: z.boolean().optional(),
  visible: z.boolean().optional(),
}) {}

export interface MenuShortcut {
  readonly formatted: { readonly value: string };
}

@variant("core:ui-menu:action")
export class MenuAction extends MenuItem.withFields({
  type: z.enum(["action", "checkbox", "radio"]).optional(),
  shortcut: z
    .custom<MenuShortcut>((v) => typeof v === "object" && v !== null && "formatted" in v)
    .optional(),
  checked: z.boolean().optional(),
  danger: z.boolean().optional(),
  run: z.custom<() => void | Promise<void>>((v) => typeof v === "function"),
}) {}

@variant("core:ui-menu:submenu")
export class MenuSubmenu<TContext = void> extends MenuItem.withFields({
  menu: z.custom<Menu<any>>((v) => v instanceof Menu),
}) {
  declare readonly menu: Menu<TContext>;
}

export interface ResolvedMenuItem {
  readonly item: MenuItem;
  readonly groups?: readonly ResolvedMenuGroup[];
}

export interface ResolvedMenuGroup {
  readonly id: string;
  readonly items: readonly ResolvedMenuItem[];
}

export class MenuGroup<TContext = void> {
  private readonly slot = new HookSlot<TContext, readonly MenuItem[]>();


  constructor(readonly id: string, private readonly defaults: HookTerminal<TContext, readonly MenuItem[]> = () => []) {
  }

  use(handler: HookHandler<TContext, readonly MenuItem[]>): void {
    if (!getCurrentScope()?.active) throw new Error("MenuGroup.use() requires an active EffectScope");
    this.slot.use(handler);
  }

  resolve(context: TContext): readonly MenuItem[] {
    return this.slot.run(context, this.defaults);
  }
}

export class Menu<TContext = void, TGroup extends string = string> {
  private readonly slot = new HookSlot<TContext, readonly MenuGroup<TContext>[]>();

  private readonly defaults: HookTerminal<TContext, readonly MenuGroup<TContext>[]>;

  readonly groups: Readonly<Record<TGroup, MenuGroup<TContext>>>;

  constructor(definitions: Record<TGroup, HookTerminal<TContext, readonly MenuItem[]>>) {
    this.groups = Object.freeze(Object.fromEntries(
      Object.entries<HookTerminal<TContext, readonly MenuItem[]>>(definitions)
        .map(([id, defaults]) => [id, new MenuGroup(id, defaults)]),
    )) as Readonly<Record<TGroup, MenuGroup<TContext>>>;
    this.defaults = () => Object.values<MenuGroup<TContext>>(this.groups);
  }

  use(handler: HookHandler<TContext, readonly MenuGroup<TContext>[]>): void {
    if (!getCurrentScope()?.active) throw new Error("Menu.use() requires an active EffectScope");
    this.slot.use(handler);
  }

  resolve(context: TContext): readonly ResolvedMenuGroup[] {
    return this.slot.run(context, this.defaults).flatMap((group) => {
      const items = group.resolve(context).flatMap((item): ResolvedMenuItem[] => {
        if (item.visible === false) return [];
        if (item instanceof MenuSubmenu) {
          const groups = item.menu.resolve(context);
          return groups.length ? [{ item, groups }] : [];
        }
        return item instanceof MenuAction ? [{ item }] : [];
      });
      return items.length ? [{ id: group.id, items }] : [];
    });
  }
}

export function findMenuAction(
  groups: readonly ResolvedMenuGroup[],
  path: readonly string[],
): MenuAction | undefined {
  const group = groups.find((group) => group.id === path[0]);
  const entry = group?.items.find(({ item }) => item.id === path[1]);
  if (!entry || entry.item.disabled || entry.item.visible === false) return;
  if (entry.groups) return findMenuAction(entry.groups, path.slice(2));
  if (path.length === 2 && entry.item instanceof MenuAction) return entry.item;
}
