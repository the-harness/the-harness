import { AsrService } from "@harness/asr";
import { ApiKeyAuthService, NoAuthService, type AuthService, type ApiKeyAuthOptions } from "@harness/auth";
import { brand } from "@harness/brand";
import { DeepSeekAsrProvider, DeepSeekAsrService } from "@harness/deepseek-asr";
import {
  DEEPSEEK_DEFAULT_BASE_URL,
  DEEPSEEK_DEFAULT_MODELS,
  mergeDeepSeekModels,
  toDeepSeekModelConfigs,
  type DeepSeekModelConfig,
} from "@harness/deepseek-core";
import { DeepSeekFileService } from "@harness/deepseek-files";
import { CacheWrite1hTokensField, DeepSeekLlmProvider } from "@harness/deepseek-llm";
import { DeepSeekOcrService } from "@harness/deepseek-ocr";
import { DeepSeekTtsService } from "@harness/deepseek-tts";
import { DeepSeekWebSearchProvider } from "@harness/deepseek-web-search";
import {
  createDescriptor,
  inject,
  optionalInject,
  type Descriptor,
  type Scope,
  type ServiceConstructor,
} from "@harness/di";
import type { ModelProviderId } from "@harness/model";
import { ModelCatalogService } from "@harness/model-catalog";
import { useModelCatalogRefresh } from "@harness/model-catalog/setups";
import { ModelPricingService } from "@harness/model-pricing";
import {
  ModelsDevPricingCatalogService,
  createTokenRateStrategy,
  type ProviderPricingConfig,
} from "@harness/model-pricing/token-rate";
import { ModelProviderManager } from "@harness/model-provider";
import { OpenAIModelCatalogService } from "@harness/openai-model-catalog";
import { toValue, type MaybeRefOrGetter } from "reactivity";

export * from "@harness/deepseek-asr";
export * from "@harness/deepseek-core";
export * from "@harness/deepseek-files";
export * from "@harness/deepseek-llm";
export * from "@harness/deepseek-ocr";
export * from "@harness/deepseek-tts";
export * from "@harness/deepseek-web-search";

export interface DeepSeekProviderOptions {
  readonly id?: string;
  readonly baseUrl?: string;
  readonly catalogUrl?: string;
  readonly apiKey?: ApiKeyAuthOptions["apiKey"];
  readonly auth?: ServiceConstructor<AuthService> | Descriptor<AuthService>;
  readonly models?: MaybeRefOrGetter<readonly DeepSeekModelConfig[]>;
  readonly catalogRefreshIntervalMs?: number | false;
  readonly preferFilesApi?: boolean;
  readonly defaultReasoningEffort?: string;
  readonly pricing?: ProviderPricingConfig;
  readonly fetch?: typeof fetch;
}

export function createDeepSeekProviderScope(
  providerManager: ModelProviderManager,
  options: DeepSeekProviderOptions = {},
): Scope {
  const baseUrl = options.baseUrl ?? DEEPSEEK_DEFAULT_BASE_URL;
  const catalogUrl = new URL(options.catalogUrl ?? baseUrl);
  if (options.catalogUrl === undefined) {
    catalogUrl.pathname = `${catalogUrl.pathname.replace(/\/+$/, "")}/models`;
  }
  const authEntry = options.auth ?? (
    options.apiKey === undefined
      ? NoAuthService
      : createDescriptor(ApiKeyAuthService, { apiKey: options.apiKey })
  );

  const providerScope = providerManager.createProviderScope(options.id ?? "deepseek");
  try {
    providerScope.provide(authEntry);
    providerScope.provideAll([
      createDescriptor(OpenAIModelCatalogService, {
        url: catalogUrl.href,
        fetch: options.fetch,
      }),
      createDescriptor(DeepSeekFileService, {
        baseUrl,
        fetch: options.fetch,
      }),
      createDescriptor(DeepSeekWebSearchProvider, {
        baseUrl,
        fetch: options.fetch,
      }),
      createDescriptor(DeepSeekTtsService, {
        baseUrl,
        fetch: options.fetch,
      }),
      createDescriptor(DeepSeekAsrService, {
        baseUrl,
        fetch: options.fetch,
      }),
      createDescriptor(DeepSeekOcrService, {
        baseUrl,
        fetch: options.fetch,
      }),
    ]);
    providerScope.setup(() => {
      const catalog = inject(ModelCatalogService);
      providerScope.provide(createDescriptor(DeepSeekLlmProvider, {
        baseUrl,
        models: () => {
          const configured = options.models === undefined ? undefined : toValue(options.models);
          const discovered = catalog.models;
          const selected = configured ?? DEEPSEEK_DEFAULT_MODELS;
          if (discovered === undefined) return selected;
          const projected = toDeepSeekModelConfigs(discovered, selected.map((model) => model.id));
          if (configured !== undefined) return mergeDeepSeekModels(projected, configured);
          if (projected.length === 0) return selected;
          const discoveredIds = new Set(projected.map((model) => model.id));
          return mergeDeepSeekModels(
            selected.filter((model) => discoveredIds.has(model.id)),
            projected,
          );
        },
        preferFilesApi: options.preferFilesApi,
        defaultReasoningEffort: options.defaultReasoningEffort,
        fetch: options.fetch,
      }));
    });
    const intervalMs = options.catalogRefreshIntervalMs;
    if (intervalMs !== false) {
      providerScope.setup(() => {
        useModelCatalogRefresh(inject(ModelCatalogService), { intervalMs: intervalMs ?? 60_000 });
      });
    }
    providerScope.setup(() => {
      const pricingService = optionalInject(ModelPricingService);
      if (!pricingService) return;
      const strategy = createTokenRateStrategy({
        catalog: optionalInject(ModelsDevPricingCatalogService),
        vendor: "deepseek",
        getConfig: () => options.pricing,
        getCacheWrite1hTokens: (usage) => usage.get(CacheWrite1hTokensField),
      });
      pricingService.use(brand<ModelProviderId>(options.id ?? "deepseek"), strategy);
    });
    providerScope.setup(() => {
      const asrService = optionalInject(AsrService);
      if (!asrService) return;
      const providerId = options.id ? `${options.id}-asr` : "deepseek-asr";
      asrService.useProvider(new DeepSeekAsrProvider(inject(DeepSeekAsrService), providerId));
    });
    return providerScope;
  } catch (error) {
    providerScope.dispose();
    throw error;
  }
}
