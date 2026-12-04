```ts
class DeepSeekLlmProvider extends LlmProvider implements WebSearchProvider {
  readonly options: DeepSeekLlmProviderOptions;
  override readonly models: readonly LlmModelInfo[]; // 仅发布目录与显式配置合并后具备完整元数据的模型
  constructor(options?: DeepSeekLlmProviderOptions); // 只读取 models 配置；目录读取与合并由 useDeepSeekProvider 装配
  override stream(request: LlmRequest): LlmStream; // 元数据不完整时请求失败；支持 Messages 协议、思考档位与 Files API 自动上传与降级
  webSearch(request: WebSearchRequest): Promise<readonly WebSearchResultItem[]>; // 调用 DeepSeek POST /v1/tools/search
}
```
