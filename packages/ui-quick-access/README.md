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
  readonly items: ComputedRef<readonly QuickAccessItem[]>; // Dynamic item sources for command palette
  use(source: MaybeRefOrGetter<readonly QuickAccessItem[]>): void; // Register command palette item source in current EffectScope; auto-unregisters with Scope
}
```
