```ts
interface GeminiModelCatalogOptions {
  readonly url: string; // full model list URL, e.g. https://generativelanguage.googleapis.com/v1beta/models
  readonly headers?: Readonly<Record<string, string>>;
  readonly fetch?: typeof fetch;
}

class GeminiModelCatalogService extends ModelCatalogService { // injects AuthService; GETs url and reads the models array
  readonly options: GeminiModelCatalogOptions;
  constructor(options: GeminiModelCatalogOptions);
}
function parseGeminiModelListing(value: unknown): readonly unknown[]; // validates models array and non-empty names per Gemini listing protocol; throws on duplicates or invalid entries; preserves raw entries
```
