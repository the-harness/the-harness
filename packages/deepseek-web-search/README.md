```ts
class DeepSeekWebSearchProvider extends WebSearchProvider {
  readonly options: DeepSeekWebSearchProviderOptions;
  constructor(options?: DeepSeekWebSearchProviderOptions);
  override search(request: DeepSeekSearchRequest): Promise<readonly DeepSeekSearchResultItem[]>; // supports dual-mode search via POST /v1/tools/search and Messages web_search_20250305
  fetch(url: string, signal?: AbortSignal): Promise<DeepSeekFetchResult>; // calls POST /v1/tools/fetch to retrieve page Markdown
}
```
