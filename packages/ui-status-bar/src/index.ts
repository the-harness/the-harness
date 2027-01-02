import { defineUiSlot } from "@harness/ui-di";
import { Menu, MenuAction } from "@harness/ui-menu";
import { computed, getCurrentScope, markRaw, onScopeDispose, reactive, type Component, type ComputedRef } from "vue";

export const StatusBarSlot = defineUiSlot();

export interface StatusBarMenuContext {
  readonly items: readonly { readonly id: string; readonly name?: string; readonly text: string }[];
  readonly hiddenItems: readonly string[];
  readonly toggleItem: (id: string) => Promise<void>;
}

export interface StatusBarItem {
  readonly id: string;
  name?: string;
  text: string;
  tooltip?: string | { markdown: string; supportThemeIcons?: boolean };
  color?: string;
  background?: "warning" | "error";
  accessibilityInformation?: { label: string; role?: string };
  command?: string;
  alignment: "left" | "right";
  priority: number;
  component?: Component;
  visible: boolean;
}

export class UiStatusBarService {
  readonly menu: Menu<StatusBarMenuContext, "items"> = new Menu({
    items: (context: StatusBarMenuContext) =>
      context.items.map(
        (item) =>
          MenuAction.create({
            id: item.id,
            label: item.name ?? (item.text.replace(/\$\([^)]+\)/g, "").trim() || item.id),
            type: "checkbox",
            checked: !context.hiddenItems.includes(item.id),
            run: () => context.toggleItem(item.id),
          }),
      ),
  });
  private readonly items = reactive(new Map<string, StatusBarItem>());
  private counter = 0;
  private disposed = false;

  readonly leftItems: ComputedRef<readonly StatusBarItem[]> = computed(() =>
    Array.from(this.items.values())
      .filter((item) => item.visible && item.alignment === "left")
      .sort((a, b) => b.priority - a.priority),
  );

  readonly rightItems: ComputedRef<readonly StatusBarItem[]> = computed(() =>
    Array.from(this.items.values())
      .filter((item) => item.visible && item.alignment === "right")
      .sort((a, b) => b.priority - a.priority),
  );

  constructor() {
    onScopeDispose(() => {
      this.disposed = true;
      this.items.clear();
    });
  }

  useItem(options?: {
    id?: string;
    name?: string;
    alignment?: "left" | "right";
    priority?: number;
    component?: Component;
    visible?: boolean;
  }): StatusBarItem {
    if (this.disposed) throw new Error("UiStatusBarService is disposed");
    if (!getCurrentScope()?.active) {
      throw new Error("useItem() requires an active EffectScope");
    }
    const id = options?.id ?? `status-${++this.counter}`;
    if (this.items.has(id)) {
      throw new Error(`Status bar item '${id}' already exists`);
    }
    const item = reactive<StatusBarItem>({
      id,
      ...(options?.name !== undefined ? { name: options.name } : {}),
      text: "",
      alignment: options?.alignment ?? "left",
      priority: options?.priority ?? 0,
      ...(options?.component ? { component: markRaw(options.component) } : {}),
      visible: options?.visible ?? Boolean(options?.component),
    });
    onScopeDispose(() => {
      if (this.items.get(id) === item) {
        this.items.delete(id);
      }
    });
    this.items.set(id, item);
    return item;
  }
}
