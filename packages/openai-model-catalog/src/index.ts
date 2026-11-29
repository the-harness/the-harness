import { AuthService } from "@harness/auth";
import { inject } from "@harness/di";
import { ModelCatalogService } from "@harness/model-catalog";

export interface OpenAIModelCatalogOptions {
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly fetch?: typeof fetch;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function parseOpenAIModelListing(value: unknown): readonly unknown[] {
  const data = record(value)?.["data"];
  if (!Array.isArray(data)) throw new Error("Model catalog response has no 'data' array");
  const seen = new Set<string>();
  for (const entry of data) {
    const id = record(entry)?.["id"];
    if (typeof id !== "string" || id.length === 0) {
      throw new Error("Model catalog entry has no non-empty string 'id'");
    }
    if (seen.has(id)) throw new Error(`Model catalog contains duplicate id '${id}'`);
    seen.add(id);
  }
  return data;
}

export class OpenAIModelCatalogService extends ModelCatalogService {
  readonly options: OpenAIModelCatalogOptions;
  protected readonly auth = inject(AuthService);

  constructor(options: OpenAIModelCatalogOptions) {
    super();
    this.options = options;
  }

  protected override async load(signal?: AbortSignal): Promise<readonly unknown[]> {
    const authorization = await this.auth.authorize({
      url: this.options.url,
      method: "GET",
      signal,
    });
    signal?.throwIfAborted();
    const headers = new Headers({ Accept: "application/json", ...this.options.headers });
    for (const [name, value] of Object.entries(authorization.headers)) headers.set(name, value);
    const response = await (this.options.fetch ?? globalThis.fetch)(this.options.url, {
      method: "GET",
      redirect: "error",
      headers,
      signal,
    });
    if (!response.ok) throw new Error(`Model catalog request failed with HTTP ${response.status}`);
    return parseOpenAIModelListing(await response.json());
  }
}
