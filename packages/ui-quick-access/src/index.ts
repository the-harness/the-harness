import {
  computed,
  getCurrentScope,
  onScopeDispose,
  reactive,
  toValue,
  type ComputedRef,
  type MaybeRefOrGetter,
} from "vue";
import type { QuickAccessItem } from "./quickAccess.ts";

export class UiQuickAccessService {
  private readonly sources = reactive(new Set<MaybeRefOrGetter<readonly QuickAccessItem[]>>());

  readonly items: ComputedRef<readonly QuickAccessItem[]> = computed(() =>
    Array.from(this.sources).flatMap((source) => toValue(source)),
  );

  constructor() {
    onScopeDispose(() => {
      this.sources.clear();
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
}

export { default as CommandPalette } from "./components/CommandPalette.vue";

export type { QuickAccessItem, QuickAccessShortcut } from "./quickAccess.ts";
