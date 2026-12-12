```ts
function fetchCatalogJson(options: CatalogFetchOptions): Promise<unknown>; // sends an authenticated GET JSON request and validates the HTTP response

abstract class ModelCatalogService {
  readonly models: readonly unknown[] | undefined; // undefined before first refresh; holds latest successful snapshot; empty array clears, failure preserves, stale requests do not overwrite newer ones
  refresh(signal?: AbortSignal): Promise<readonly unknown[]>; // aborted calls do not load or affect in-flight refreshes
  protected abstract load(signal?: AbortSignal): Promise<readonly unknown[]>; // protocol implementations load and validate; base class imposes no ID field or entry shape
}
```

```ts
interface ModelCatalogRefreshOptions {
  readonly intervalMs?: number; // delay from one completed request to the next; refreshes once if omitted or <= 0
  readonly timeoutMs?: number; // per-request timeout; default 10s
}

const useModelCatalogRefresh: (catalog: ModelCatalogService, options?: ModelCatalogRefreshOptions) => void; // @harness/model-catalog/setups: refreshes in the background in the current EffectScope; aborts requests and stops timers on dispose, preserving snapshot on failure
```
