```ts
const useDeepSeekProvider: (options?: DeepSeekProviderOptions) => void; // @harness/deepseek/setups: creates a full DeepSeek Provider child Scope under ModelProviderManager (integrating Auth, ModelProvider, FileService, Web, TTS, ASR, OCR), disposed with the current EffectScope
const useDeepSeekModelProviderDefinition: () => void; // @harness/deepseek/setups: registers the "deepseek" definition with ProviderManagerService

// @harness/deepseek/workbench
const useDeepSeekProviderEditor: () => void; // registers the "deepseek" editor form component with UiProviderManagerService

interface DeepSeekProviderOptions {
  readonly id?: string;
  readonly baseUrl?: string; // API base URL; catalog defaults to appending /models to its path while preserving existing query params
  readonly catalogUrl?: string; // optional full catalog URL using this provider's auth; path and query params are used verbatim
  readonly apiKey?: ApiKeyAuthOptions["apiKey"];
  readonly auth?: ServiceConstructor<AuthService> | Descriptor<AuthService>;
  readonly models?: MaybeRefOrGetter<readonly DeepSeekModelConfig[]>; // explicitly bound models and configs; defaults to built-in model IDs, empty array binds none
  readonly catalogRefreshIntervalMs?: number | false;
  readonly preferFilesApi?: boolean;
  readonly defaultReasoningEffort?: string; // same as DeepSeekLlmProviderOptions
  readonly pricing?: ProviderPricingConfig; // optional provider pricing overrides and billing mode
  readonly fetch?: typeof fetch;
}
```
