```ts
interface StatusBarItem {
  readonly id: string;
  name?: string;
  text: string;
  tooltip?: string | { markdown: string };
  color?: string;
  background?: "warning" | "error";
  accessibilityInformation?: { label: string; role?: string };
  command?: string;
  alignment: "left" | "right";
  priority: number;
  visible: boolean;
}

class UiStatusBarService {
  readonly leftItems: ComputedRef<readonly StatusBarItem[]>;
  readonly rightItems: ComputedRef<readonly StatusBarItem[]>;
  useItem(options?: {
    id?: string;
    alignment?: "left" | "right";
    priority?: number;
  }): StatusBarItem; // Create item in current EffectScope; auto-removed with Scope
}
```
