import { shallowRef } from "reactivity";

export { startModelCatalogRefresh } from "./refresh.ts";
export type { ModelCatalogRefreshOptions } from "./types.ts";

export interface CatalogFetchOptions {
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly fetch?: typeof fetch;
  readonly authorize?: (ctx: {
    readonly url: string;
    readonly method: string;
    readonly signal?: AbortSignal;
  }) =>
    | Promise<{ readonly headers: Readonly<Record<string, string>> }>
    | { readonly headers: Readonly<Record<string, string>> };
  readonly signal?: AbortSignal;
}

export async function fetchCatalogJson(options: CatalogFetchOptions): Promise<unknown> {
  const authorization = await options.authorize?.({
    url: options.url,
    method: "GET",
    signal: options.signal,
  });
  options.signal?.throwIfAborted();
  const headers = new Headers({ Accept: "application/json", ...options.headers });
  if (authorization) {
    for (const [name, value] of Object.entries(authorization.headers)) {
      headers.set(name, value);
    }
  }
  const response = await (options.fetch ?? globalThis.fetch)(options.url, {
    method: "GET",
    redirect: "error",
    headers,
    signal: options.signal,
  });
  if (!response.ok) throw new Error(`Model catalog request failed with HTTP ${response.status}`);
  return response.json();
}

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
