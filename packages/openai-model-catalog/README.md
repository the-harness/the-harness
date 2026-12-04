```ts
interface OpenAIModelCatalogOptions {
  readonly url: string; // 完整模型列表 URL，例如 https://api.example.com/v1/models；路径和查询参数不改写
  readonly headers?: Readonly<Record<string, string>>;
  readonly fetch?: typeof fetch;
}

class OpenAIModelCatalogService extends ModelCatalogService { // 注入 AuthService；GET 指定 URL，读取 data 数组
  readonly options: OpenAIModelCatalogOptions;
  constructor(options: OpenAIModelCatalogOptions);
}
function parseOpenAIModelListing(value: unknown): readonly unknown[]; // 按 OpenAI 列表协议校验 data 数组和非空字符串 id，重复 ID 或无效条目报错；直接保留原始条目
```
