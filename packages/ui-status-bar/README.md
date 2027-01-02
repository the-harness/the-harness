```ts
const StatusBarSlot: UiSlot

interface StatusBarItem {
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

interface StatusBarMenuContext {
  readonly items: readonly { readonly id: string; readonly name?: string; readonly text: string }[];
  readonly hiddenItems: readonly string[];
  readonly toggleItem: (id: string) => Promise<void>;
}

class UiStatusBarService {
  readonly menu: Menu<StatusBarMenuContext, "items">; // Status bar context menu; supports extension contributions
  readonly leftItems: ComputedRef<readonly StatusBarItem[]>;
  readonly rightItems: ComputedRef<readonly StatusBarItem[]>;
  useItem(options?: {
    id?: string;
    name?: string;
    alignment?: "left" | "right";
    priority?: number;
    component?: Component;
    visible?: boolean;
  }): StatusBarItem; // Create item in current EffectScope; auto-removed with Scope
}
```
