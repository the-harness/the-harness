```ts
const ProviderReportedCostField: FieldKey<LlmUsage, { readonly amount: number; readonly currency: string }>; // LlmUsage extension for provider-reported request cost

class ConfiguredLlmProvider extends ModelProvider {
  constructor(state: ShallowRef<RuntimeProvider | undefined>);
  readonly models: readonly LlmModelInfo[];
  setupModel(modelId: ModelId): void;
}

// @harness/pi-ai/setups
function usePiAiCatalogRpcHandlers(): void; // registers model catalog discovery RPC
function usePiAiModelProviderDefinition(): void; // registers PiAi protocol definitions with ProviderManagerService

// @harness/pi-ai/workbench
function usePiAiProviderEditor(): void; // registers PiAi protocol editor form components with UiProviderManagerService
```
