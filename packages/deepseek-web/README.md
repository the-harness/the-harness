```ts
class DeepSeekWebService {
  readonly options: DeepSeekWebServiceOptions;
  constructor(options?: DeepSeekWebServiceOptions);
  search(request: DeepSeekSearchRequest): Promise<readonly DeepSeekSearchResultItem[]>; // 支持 POST /v1/tools/search 与 Messages web_search_20250305 双模式搜索
  fetch(url: string, signal?: AbortSignal): Promise<DeepSeekFetchResult>; // 调用 POST /v1/tools/fetch 获取页面 Markdown
}
```
