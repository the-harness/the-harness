import { shallowRef } from "reactivity";

export { useModelCatalogRefresh } from "./refresh.ts";
export type { ModelCatalogRefreshOptions } from "./types.ts";

export abstract class ModelCatalogService {
  protected readonly snapshot = shallowRef<readonly unknown[]>();
  protected requestVersion = 0;

  protected abstract load(signal?: AbortSignal): Promise<readonly unknown[]>;

  get models(): readonly unknown[] | undefined {
    return this.snapshot.value;
  }

  async refresh(signal?: AbortSignal): Promise<readonly unknown[]> {
    signal?.throwIfAborted();
    const version = ++this.requestVersion;
    const models = await this.load(signal);
    signal?.throwIfAborted();
    if (version === this.requestVersion) this.snapshot.value = models;
    return models;
  }
}
