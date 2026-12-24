```ts
abstract class ModelProvider {
  abstract readonly models: readonly LlmModelInfo[];
  abstract setupModel(modelId: ModelId): void; // called inside modelScope.setup() to register the ModelService for modelId
}

interface ModelServiceFactory {
  readonly models: readonly LlmModelInfo[];
  canSend?(messages: readonly Message[]): boolean;
  stream(request: ModelRequest): LlmStream;
}

class DelegatingModelService extends ModelService { // delegates ModelService to a ModelServiceFactory
  constructor(modelId: ModelId, factory: ModelServiceFactory);
}

interface WrapModelServiceContext {
  readonly modelId: ModelId;
  readonly providerId: ModelProviderId;
  readonly service: ModelService;
}

interface ModelProviderManagerHooks {
  readonly wrapModelService: HookSlot<WrapModelServiceContext, ModelService>; // wraps every ModelService created in createModelScope / getModelScope
}

class ModelProviderManager {
  readonly hooks: ModelProviderManagerHooks;
  readonly providers: ShallowReactive<ReadonlyMap<ModelProviderId, Scope>>; // all Provider child Scopes under the current scope
  readonly models: readonly LlmModelInfo[]; // reactively aggregates models across all ModelProvider child Scopes
  createProviderScope(id?: ModelProviderId): Scope;
  createModelScope(modelId: ModelId): Scope | undefined; // creates an isolated model child Scope for modelId (with its own ModelOptions)
  getModelScope(modelId: ModelId): Scope | undefined; // lazily creates and caches the model child Scope set up by ModelProvider.setupModel
}
```
