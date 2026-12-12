import { ApiKeyAuthService } from "@harness/auth";
import { brand } from "@harness/brand";
import { createDescriptor, CurrentScope, defineSetup, inject, type Scope } from "@harness/di";
import type { ModelProviderId } from "@harness/model";
import { GeminiModelCatalogService } from "@harness/gemini-model-catalog";
import { ModelCatalogService } from "@harness/model-catalog";
import { ModelProvider, ModelProviderManager } from "@harness/model-provider";
import { OpenAIModelCatalogService } from "@harness/openai-model-catalog";
import { ProviderManagerService } from "@harness/provider-manager";
import { RpcServerService } from "@harness/rpc";
import { onScopeDispose, shallowRef, watch } from "reactivity";
import { catalogUrlFor, toConfiguredModel } from "./catalog.ts";
import {
  DiscoverModelsSchema,
  PiAiCatalogContract,
  PiAiConfigSchema,
  providerProtocols,
  usesAutomaticModelCatalog,
  type ConfiguredModel,
  type ProviderProtocol,
} from "./contract.ts";
import { ConfiguredLlmProvider, type RuntimeProvider } from "./llm.ts";

async function fetchPiAiCatalog(
  owner: Scope,
  url: string,
  protocol: ProviderProtocol,
  apiKey?: string,
  signal?: AbortSignal,
): Promise<ConfiguredModel[]> {
  const scope = owner.createChild();
  try {
    const catalogOptions = {
      url,
      headers: { "User-Agent": "deepseek-harness/1.0" },
    };
    scope.provideAll([
      createDescriptor(ApiKeyAuthService, {
        apiKey: apiKey ?? "",
        headerName: protocol === "google-generative-ai" ? "x-goog-api-key" : undefined,
      }),
      protocol === "google-generative-ai"
        ? createDescriptor(GeminiModelCatalogService, catalogOptions)
        : createDescriptor(OpenAIModelCatalogService, catalogOptions),
    ]);
    const timeout = AbortSignal.timeout(20_000);
    const models = await scope
      .get(ModelCatalogService)
      .refresh(signal ? AbortSignal.any([signal, timeout]) : timeout);
    return models.flatMap((entry) => {
      const model = toConfiguredModel(entry);
      return model ? [model] : [];
    });
  } finally {
    scope.dispose();
  }
}

export const usePiAiCatalogRpcHandlers = defineSetup(() => {
  const scope = inject(CurrentScope);
  inject(RpcServerService).useHandlers(PiAiCatalogContract, {
    discover(input, { signal }) {
      const parsed = DiscoverModelsSchema.parse(input);
      return fetchPiAiCatalog(scope, catalogUrlFor(parsed), parsed.protocol, parsed.apiKey, signal);
    },
  });
});

export const usePiAiModelProviderDefinition = defineSetup(() => {
  const manager = inject(ModelProviderManager);
  const owner = inject(CurrentScope);
  const providerManager = inject(ProviderManagerService);
  for (const [protocol, name] of Object.entries(providerProtocols) as [ProviderProtocol, string][]) {
    providerManager.use({
      type: protocol,
      name,
      schema: PiAiConfigSchema,
      setup(config, rawId) {
        const id = brand<ModelProviderId>(rawId);
        const state = shallowRef<RuntimeProvider>();
        const scope = manager.createProviderScope(id);
        let catalogRequest: AbortController | undefined;
        try {
          scope.provide(ModelProvider, createDescriptor(ConfiguredLlmProvider, state));
        } catch (error) {
          scope.dispose();
          throw error;
        }
        watch(
          config,
          (next) => {
            catalogRequest?.abort();
            const resolvedProtocol = next.protocol ?? protocol;
            const summary = {
              id,
              name: id,
              protocol: resolvedProtocol,
              baseUrl: next.baseUrl,
              catalogUrl: next.catalogUrl,
              autoDiscover: next.autoDiscover,
              models: next.models,
              revision: "",
              hasApiKey: Boolean(next.apiKey),
            };
            state.value = { summary, apiKey: next.apiKey };
            if (!usesAutomaticModelCatalog(summary)) return;
            const request = new AbortController();
            catalogRequest = request;
            void fetchPiAiCatalog(owner, catalogUrlFor(summary), resolvedProtocol, next.apiKey, request.signal).then(
              (models) => {
                if (!request.signal.aborted && state.value) {
                  state.value = { ...state.value, catalog: models };
                }
              },
              () => {},
            );
          },
          { immediate: true },
        );
        onScopeDispose(() => {
          catalogRequest?.abort();
          scope.dispose();
        });
      },
    });
  }
});
