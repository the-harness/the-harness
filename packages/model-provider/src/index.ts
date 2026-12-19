import { brand } from "@harness/brand";
import { ExtensibleFields } from "@harness/variants";
import {
  createDescriptor,
  CurrentScope,
  inject,
  optionalInject,
  trackSetupDependency,
  useServices,
  type Scope,
} from "@harness/di";
import { HookSlot } from "@harness/hooks";
import { type LlmStream } from "@harness/llm";
import {
  LlmModelInfo,
  ModelOptions,
  ModelService,
  type ModelId,
  type ModelRequest,
  type ModelServiceRequest,
  type ModelProviderId,
} from "@harness/model";
import {
  computed,
  onScopeDispose,
  shallowReactive,
  type ComputedRef,
  type ShallowReactive,
} from "reactivity";

export type { ModelRequest, ModelServiceRequest } from "@harness/model";

export abstract class ModelProvider {
  abstract readonly models: readonly LlmModelInfo[];
  abstract setupModel(modelId: ModelId): void;

}

class DelegatingModelProvider extends ModelProvider {
  readonly #target: ModelProvider;

  constructor(target: ModelProvider) {
    super();
    this.#target = target;
  }

  get models(): readonly LlmModelInfo[] {
    return this.#target.models;
  }

  override setupModel(modelId: ModelId): void {
    this.#target.setupModel(modelId);
  }
}

export interface ModelServiceFactory {
  readonly models: readonly LlmModelInfo[];
  stream(request: ModelRequest): LlmStream;
}

function mergeModelOptions(
  scoped: ModelOptions | undefined,
  override: ModelOptions | undefined,
): ModelOptions | undefined {
  if (scoped === undefined) return override;
  if (override === undefined) return scoped;
  return new ModelOptions({
    ...ModelOptions.serialize(scoped),
    ...ModelOptions.serialize(override),
  });
}

export class DelegatingModelService extends ModelService {
  readonly #modelId: ModelId;
  readonly #factory: ModelServiceFactory;
  readonly #scopedOptions = optionalInject(ExtensibleFields);

  constructor(modelId: ModelId, factory: ModelServiceFactory) {
    super();
    this.#modelId = modelId;
    this.#factory = factory;
  }

  override get model(): LlmModelInfo | undefined {
    return this.#factory.models.find((candidate) => candidate.id === this.#modelId);
  }

  override stream(request: ModelServiceRequest): LlmStream {
    const info = this.model;
    if (info === undefined) {
      throw new Error(`unknown model '${this.#modelId}'`);
    }
    const options = mergeModelOptions(this.#scopedOptions, request.options);
    return this.#factory.stream({ ...request, options, model: this.#modelId });
  }
}

class WrappedModelService extends ModelService {
  readonly #target: ModelService;

  constructor(target: ModelService) {
    super();
    this.#target = target;
  }

  override get model(): LlmModelInfo | undefined {
    return this.#target.model;
  }

  override stream(request: ModelServiceRequest): LlmStream {
    return this.#target.stream(request);
  }
}

export interface WrapModelServiceContext {
  readonly modelId: ModelId;
  readonly providerId: ModelProviderId;
  readonly service: ModelService;
}

export interface ModelProviderManagerHooks {
  readonly wrapModelService: HookSlot<WrapModelServiceContext, ModelService>;
}

interface CachedModelScope {
  readonly scope: Scope;
  readonly provider: ModelProvider;
}

export class ModelProviderManager {
  readonly hooks: ModelProviderManagerHooks = {
    wrapModelService: new HookSlot(),
  };
  readonly #providers = shallowReactive(new Map<ModelProviderId, Scope>());

  protected readonly currentScope = inject(CurrentScope);
  protected nextProviderIndex = 0;
  readonly #modelScopes = new Map<Scope | CurrentScope, Map<ModelId, CachedModelScope>>();

  constructor() {
    onScopeDispose(() => {
      const results = [...this.#providers.values()].map((scope) => {
        try {
          scope.dispose();
        } catch (error) {
          return { error };
        }
        return undefined;
      });
      this.#providers.clear();
      this.#modelScopes.clear();
      const failure = results.find((result) => result !== undefined);
      if (failure !== undefined) throw failure.error;
    });
  }

  get providers(): ShallowReactive<ReadonlyMap<ModelProviderId, Scope>> {
    return this.#providers;
  }

  protected readonly allModels: ComputedRef<readonly LlmModelInfo[]> = computed(() => {
    const out: LlmModelInfo[] = [];
    for (const [providerId] of this.#providers) {
      const scoped = this.getScopedProvider(providerId);
      if (scoped !== undefined) {
        out.push(...scoped.models);
      }
    }
    return out;
  });

  get models(): readonly LlmModelInfo[] {
    return this.allModels.value;
  }

  createProviderScope(id: ModelProviderId = this.nextGeneratedId()): Scope {
    if (this.#providers.has(id)) {
      throw new Error(`provider '${id}' already exists`);
    }

    const child = this.currentScope.createChild({ id });
    this.#providers.set(id, child);
    child.onDispose(() => {
      if (this.#providers.get(id) === child) {
        this.#providers.delete(id);
      }
    });

    return child;
  }

  protected getScopedProvider(providerId: ModelProviderId): ModelProvider | undefined {
    const scope = this.#providers.get(providerId);
    if (scope === undefined || scope.isDisposed) {
      return undefined;
    }
    const provider = scope.getOptional(ModelProvider);
    return provider instanceof ModelProvider ? provider : undefined;
  }

  createModelScope(modelId: ModelId): Scope | undefined {
    const model = this.models.find((candidate) => candidate.id === modelId);
    if (model === undefined) {
      return undefined;
    }
    const scoped = this.getScopedProvider(model.provider);
    if (scoped === undefined) {
      return undefined;
    }
    const providerScope = this.#providers.get(model.provider);
    if (providerScope?.isDisposed) {
      return undefined;
    }
    const parentScope = providerScope ?? this.currentScope;

    const child = parentScope.createChild();
    if (providerScope?.getOptional(ModelProvider) !== scoped) {
      child.provide(ModelProvider, createDescriptor(DelegatingModelProvider, scoped));
    }
    try {
      child.provide(ModelOptions);
      this.setupModelScope(child, scoped, model);
    } catch (error) {
      try {
        child.dispose();
      } catch {
        // Preserve the setup failure after retiring the failed child.
      }
      throw error;
    }
    return child;
  }

  getModelScope(modelId: ModelId): Scope | undefined {
    return this.resolveModelScope(modelId);
  }

  protected resolveModelScope(modelId: ModelId): Scope | undefined {
    const model = this.models.find((candidate) => candidate.id === modelId);
    if (model === undefined) {
      return undefined;
    }
    const scoped = this.getScopedProvider(model.provider);
    if (scoped === undefined) {
      return undefined;
    }
    const providerScope = this.#providers.get(model.provider);
    if (providerScope?.isDisposed) {
      return undefined;
    }
    const parentScope = providerScope ?? this.currentScope;

    let cache = this.#modelScopes.get(parentScope);
    if (cache === undefined) {
      cache = new Map();
      this.#modelScopes.set(parentScope, cache);
      providerScope?.onDispose(() => {
        this.#modelScopes.delete(parentScope);
      });
    }

    const cached = cache.get(modelId);
    if (cached !== undefined && !cached.scope.isDisposed && cached.provider === scoped) {
      return cached.scope;
    }
    if (cached !== undefined && !cached.scope.isDisposed) {
      cached.scope.dispose();
    }

    const child = parentScope.createChild({ id: modelId });
    if (providerScope?.getOptional(ModelProvider) !== scoped) {
      child.provide(ModelProvider, createDescriptor(DelegatingModelProvider, scoped));
    }
    try {
      this.setupModelScope(child, scoped, model);
    } catch (error) {
      try {
        child.dispose();
      } catch {
        // Preserve the setup failure after retiring the failed child.
      }
      throw error;
    }
    cache.set(modelId, { scope: child, provider: scoped });
    return child;
  }

  protected setupModelScope(child: Scope, scoped: ModelProvider, model: LlmModelInfo): void {
    const rawScope = child.createChild();
    rawScope.setup(() => scoped.setupModel(model.id));
    child.setup(() => {
      const service = trackSetupDependency(() => rawScope.getOptional(ModelService));
      if (service === undefined) return;
      const wrapped = this.hooks.wrapModelService.run(
        { modelId: model.id, providerId: model.provider, service },
        (context) => context.service,
      );
      useServices([[ModelService, createDescriptor(WrappedModelService, wrapped)]]);
    });
  }

  protected nextGeneratedId(): ModelProviderId {
    let id = brand<ModelProviderId>(`provider-${++this.nextProviderIndex}`);
    while (this.#providers.has(id)) {
      id = brand<ModelProviderId>(`provider-${++this.nextProviderIndex}`);
    }
    return id;
  }
}
