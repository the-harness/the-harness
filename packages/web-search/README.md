```ts
interface WebSearchRequest {
  readonly provider?: string;
  readonly query: string;
  readonly signal?: AbortSignal;
}

interface WebSearchResultItem {
  readonly url: string;
  readonly title: string;
  readonly snippet: string;
}

abstract class WebSearchProvider {
  abstract search(request: WebSearchRequest): Promise<readonly WebSearchResultItem[]>;
}

class WebSearchService {
  search(request: WebSearchRequest): Promise<readonly WebSearchResultItem[]>; // Delegates to WebSearchProvider in Provider child Scope or current Scope
}
```
