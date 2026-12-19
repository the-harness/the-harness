```ts
interface QuickAccessItem {
  id: string;
  title: string;
  icon: string;
  shortcut?: MenuShortcut;
  active?: MaybeRefOrGetter<boolean>;
  run: () => void;
  description?: string;
  searchText?: string; // Additional path text to match.
  prefix?: string; // Selecting this item switches mode without closing.
  preview?: () => void;
}

interface QuickAccessContext {
  readonly open: ComputedRef<boolean>;
  readonly active: ComputedRef<boolean>;
  readonly query: ComputedRef<string>;
  readonly search: ComputedRef<string>;
}

interface QuickAccessProviderResult {
  readonly items: MaybeRefOrGetter<readonly QuickAccessItem[]>;
  readonly loading?: MaybeRefOrGetter<boolean>;
  readonly hint?: MaybeRefOrGetter<string | undefined>;
  readonly emptyText?: MaybeRefOrGetter<string>;
  readonly onAccept?: () => void;
  readonly onCancel?: () => void;
}

/** Extensible: register a prefix-scoped Quick Access provider. */
interface QuickAccessProvider {
  readonly id: string;
  readonly prefix: string;
  readonly label: string;
  readonly placeholder: string;
  readonly helpDescription: string;
  readonly emptyText?: string;
  readonly filter?: boolean;
  readonly provide: (context: QuickAccessContext) => QuickAccessProviderResult;
}

class UiQuickAccessService {
  readonly items: ComputedRef<readonly QuickAccessItem[]>; // Dynamic item sources for command palette
  readonly providers: ComputedRef<readonly QuickAccessProvider[]>; // Registered prefix providers
  use(source: MaybeRefOrGetter<readonly QuickAccessItem[]>): void; // Register command palette item source in current EffectScope; auto-unregisters with Scope
  useProvider(provider: QuickAccessProvider): void; // Register prefix provider in current EffectScope; auto-unregisters with Scope
}
```
