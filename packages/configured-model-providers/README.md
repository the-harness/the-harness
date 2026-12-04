```ts
class ConfiguredModelProviders {
  constructor();
  readonly providers: ComputedRef<readonly ProviderSummary[]>; // 已配置的 provider，随增删和配置更新变化
  save(input: SaveProvider): ProviderSummary; // 保存后自动读取启用的目录，更新需提供当前 revision
  remove(id: string, revision: string): void;
  discover(input: DiscoverModels, signal?: AbortSignal): Promise<readonly ConfiguredModel[]>; // 读取 API 的模型列表
  exportStoredProviders(): readonly { readonly summary: ProviderSummary; readonly apiKey?: string; readonly catalog?: readonly ConfiguredModel[]; readonly models: readonly LlmModelInfo[] }[];
}

function useConfiguredModelProviderHandlers(): void; // 注册管理 RPC 与列表版本同步
```

```ts
// @harness/configured-model-providers/workbench
function useConfiguredModelProvidersWorkbench(): void; // 注册 Model Providers 与 Conversations 设置面板与命令
```
