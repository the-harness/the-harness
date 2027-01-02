```ts
interface OpenAIModelCatalogOptions {
  readonly url: string; // Full model list URL, e.g. https://api.example.com/v1/models; path and query params are not rewritten
  readonly headers?: Readonly<Record<string, string>>;
  readonly fetch?: typeof fetch;
}

class OpenAIModelCatalogService extends ModelCatalogService { // Injects AuthService; GETs the specified URL and reads the data array
  readonly options: OpenAIModelCatalogOptions;
  constructor(options: OpenAIModelCatalogOptions);
}
function parseOpenAIModelListing(value: unknown): readonly unknown[]; // Validates data array and non-empty string id per OpenAI listing protocol; throws on duplicate IDs or invalid entries and preserves raw entries
```
