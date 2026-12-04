```ts
interface GeminiModelCatalogOptions {
  readonly url: string; // 完整模型列表 URL，例如 https://generativelanguage.googleapis.com/v1beta/models
  readonly headers?: Readonly<Record<string, string>>;
  readonly fetch?: typeof fetch;
}

class GeminiModelCatalogService extends ModelCatalogService { // 注入 AuthService；GET 指定 URL，读取 models 数组
  readonly options: GeminiModelCatalogOptions;
  constructor(options: GeminiModelCatalogOptions);
}
function parseGeminiModelListing(value: unknown): readonly unknown[]; // 按 Gemini 列表协议校验 models 数组和非空 name，重复名称或无效条目报错；直接保留原始条目
```
