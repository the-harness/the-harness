import { ApiKeyAuthService, type AuthService } from "@harness/auth";
import {
  createDescriptor,
  inject,
  type Descriptor,
  type ServiceConstructor,
} from "@harness/di";
import { ModelCatalogService, useModelCatalogRefresh } from "@harness/model-catalog";
import { ProviderManager } from "@harness/model-provider";
import { OpenAIModelCatalogService } from "@harness/openai-model-catalog";
import { getCurrentScope, onScopeDispose, toValue, type MaybeRefOrGetter } from "reactivity";
import {
  DEEPSEEK_DEFAULT_BASE_URL,
  DEEPSEEK_DEFAULT_MODELS,
  mergeDeepSeekModels,
  toDeepSeekModelConfigs,
  type DeepSeekModelConfig,
} from "./catalog.ts";
import { DeepSeekFileService } from "./files.ts";
import { DeepSeekLlmProvider } from "./llm.ts";
import { DeepSeekAsrService, DeepSeekOcrService, DeepSeekTtsService } from "./tools.ts";
import { DeepSeekWebService } from "./web.ts";

export * from "./catalog.ts";
export * from "./files.ts";
export * from "./llm.ts";
export * from "./tools.ts";
export * from "./web.ts";

export interface DeepSeekProviderOptions {
  readonly id?: string;
  readonly baseUrl?: string;
  readonly catalogUrl?: string;
  readonly apiKey?: string | (() => Promise<string | undefined> | string | undefined);
  readonly auth?: ServiceConstructor<AuthService> | Descriptor<AuthService>;
  readonly models?: MaybeRefOrGetter<readonly DeepSeekModelConfig[]>;
  readonly catalogRefreshIntervalMs?: number;
  readonly preferFilesApi?: boolean;
  readonly defaultReasoningEffort?: string;
  readonly fetch?: typeof fetch;
}

export function useDeepSeekProvider(options: DeepSeekProviderOptions = {}): void {
  if (getCurrentScope() === undefined) {
    throw new Error("useDeepSeekProvider() requires an active EffectScope");
  }
  const providerManager = inject(ProviderManager);
  const baseUrl = options.baseUrl ?? DEEPSEEK_DEFAULT_BASE_URL;
  const catalogUrl = new URL(options.catalogUrl ?? baseUrl);
  if (options.catalogUrl === undefined) {
    catalogUrl.pathname = `${catalogUrl.pathname.replace(/\/+$/, "")}/models`;
  }
  const authEntry =
    options.auth ??
    createDescriptor(ApiKeyAuthService, {
      apiKey:
        options.apiKey ??
        (() =>
          (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.[
            "DEEPSEEK_API_KEY"
          ]),
    });

  const providerScope = providerManager.create({ id: options.id ?? "deepseek" });
  onScopeDispose(() => providerScope.dispose());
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
      createDescriptor(DeepSeekWebService, {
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
    providerScope.setup(() => {
      useModelCatalogRefresh(inject(ModelCatalogService), {
        intervalMs: options.catalogRefreshIntervalMs ?? 60_000,
      });
    });
  } catch (error) {
    providerScope.dispose();
    throw error;
  }
}
