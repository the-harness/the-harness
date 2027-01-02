import { getCurrentScope, onScopeDispose } from "reactivity";
import type { ModelCatalogService } from "./index.ts";
import type { ModelCatalogRefreshOptions } from "./types.ts";

export function startModelCatalogRefresh(
  catalog: ModelCatalogService,
  options: ModelCatalogRefreshOptions = {},
): void {
  if (getCurrentScope() === undefined) {
    throw new Error("useModelCatalogRefresh() requires an active EffectScope");
  }
  const lifetime = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const refresh = async () => {
    try {
      await catalog.refresh(AbortSignal.any([
        lifetime.signal,
        AbortSignal.timeout(options.timeoutMs ?? 10_000),
      ]));
    } catch {
      // Background discovery keeps the last successful snapshot; explicit refresh reports errors.
    }
    if (!lifetime.signal.aborted && options.intervalMs !== undefined && options.intervalMs > 0) {
      timer = setTimeout(refresh, options.intervalMs);
    }
  };
  onScopeDispose(() => {
    clearTimeout(timer);
    lifetime.abort();
  });
  void refresh();
}
