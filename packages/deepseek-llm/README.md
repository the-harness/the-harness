```ts
const CacheWrite1hTokensField: FieldKey<LlmUsage, number>; // LlmUsage extension for 1h TTL cache creation tokens

class DeepSeekLlmProvider extends ModelProvider {
  readonly options: DeepSeekLlmProviderOptions;
  override readonly models: readonly LlmModelInfo[]; // publishes only models with complete metadata after merging catalog and explicit configs
  constructor(options?: DeepSeekLlmProviderOptions); // reads models config only; catalog fetching and merging are wired by useDeepSeekProvider
  override setupModel(modelId: ModelId): void; // sets up a ModelService for modelId supporting the Messages protocol, reasoning effort, and Files API auto-upload with fallback
}
```
