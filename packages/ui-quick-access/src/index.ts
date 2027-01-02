import {
  computed,
  getCurrentScope,
  onScopeDispose,
  reactive,
  toValue,
  type ComputedRef,
  type MaybeRefOrGetter,
} from "vue";
import type { QuickAccessItem, QuickAccessProvider } from "./quickAccess.ts";

export class UiQuickAccessService {
  private readonly sources = reactive(new Set<MaybeRefOrGetter<readonly QuickAccessItem[]>>());
  private readonly registeredProviders = reactive(new Set<QuickAccessProvider>());

  readonly items: ComputedRef<readonly QuickAccessItem[]> = computed(() =>
    Array.from(this.sources).flatMap((source) => toValue(source)),
  );

  readonly providers: ComputedRef<readonly QuickAccessProvider[]> = computed(() =>
    Array.from(this.registeredProviders),
  );

  constructor() {
    onScopeDispose(() => {
      this.sources.clear();
      this.registeredProviders.clear();
    });
  }

  use(source: MaybeRefOrGetter<readonly QuickAccessItem[]>): void {
    if (!getCurrentScope()) {
      throw new Error("use() requires an active EffectScope");
    }
    this.sources.add(source);
    onScopeDispose(() => {
      this.sources.delete(source);
    });
  }

  useProvider(provider: QuickAccessProvider): void {
    if (!getCurrentScope()?.active) {
      throw new Error("useProvider() requires an active EffectScope");
    }
    this.registeredProviders.add(provider);
    onScopeDispose(() => {
      this.registeredProviders.delete(provider);
    });
  }
}

export { default as CommandPalette } from "./components/CommandPalette.vue";

export type {
  QuickAccessContext,
  QuickAccessItem,
  QuickAccessProvider,
  QuickAccessProviderResult,
} from "./quickAccess.ts";
