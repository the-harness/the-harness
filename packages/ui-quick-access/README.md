```ts
interface QuickAccessShortcut {
  readonly formatted: { readonly value: string };
}

interface QuickAccessItem {
  id: string;
  title: string;
  icon: string;
  shortcut?: QuickAccessShortcut;
  run: () => void;
  description?: string;
  searchText?: string; // Additional path text to match.
  prefix?: string; // Selecting this item switches mode without closing.
  preview?: () => void;
}

class UiQuickAccessService {
  readonly items: ComputedRef<readonly QuickAccessItem[]>; // 命令面板动态条目来源
  use(source: MaybeRefOrGetter<readonly QuickAccessItem[]>): void; // 在当前 EffectScope 中注册命令面板项来源，随 Scope 自动注销
}
```
