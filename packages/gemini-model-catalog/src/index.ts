import { AuthService } from "@harness/auth";
import { inject } from "@harness/di";
import { fetchCatalogJson, ModelCatalogService } from "@harness/model-catalog";

export interface GeminiModelCatalogOptions {
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly fetch?: typeof fetch;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function parseGeminiModelListing(value: unknown): readonly unknown[] {
  const models = record(value)?.["models"];
  if (!Array.isArray(models)) throw new Error("Model catalog response has no 'models' array");
  const seen = new Set<string>();
  for (const entry of models) {
    const name = record(entry)?.["name"];
    if (typeof name !== "string" || name.length === 0) {
      throw new Error("Model catalog entry has no non-empty string 'name'");
    }
    const id = name.startsWith("models/") ? name.slice("models/".length) : name;
    if (!id) throw new Error("Model catalog entry has empty model id");
    if (seen.has(id)) throw new Error(`Model catalog contains duplicate id '${id}'`);
    seen.add(id);
  }
  return models;
}

export class GeminiModelCatalogService extends ModelCatalogService {
  readonly options: GeminiModelCatalogOptions;
  protected readonly auth = inject(AuthService);

  constructor(options: GeminiModelCatalogOptions) {
    super();
    this.options = options;
  }

  protected override async load(signal?: AbortSignal): Promise<readonly unknown[]> {
    return parseGeminiModelListing(await fetchCatalogJson({
      url: this.options.url,
      headers: this.options.headers,
      fetch: this.options.fetch,
      authorize: (ctx) => this.auth.authorize(ctx),
      signal,
    }));
  }
}
