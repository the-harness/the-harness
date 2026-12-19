import { ApiKeyAuthService, NoAuthService } from "@harness/auth";
import {
  DEEPSEEK_DEFAULT_BASE_URL,
  toDeepSeekModelConfigs,
  type DeepSeekModelConfig,
} from "@harness/deepseek-core";
import {
  createDescriptor,
  CurrentScope,
  defineSetup,
  inject,
  optionalInject,
  type Scope,
} from "@harness/di";
import { ImageModality, TextModality } from "@harness/model";
import { ModelCatalogService } from "@harness/model-catalog";
import { ProviderPricingConfigSchema } from "@harness/model-pricing/token-rate";
import { ModelProviderManager } from "@harness/model-provider";
import { OpenAIModelCatalogService } from "@harness/openai-model-catalog";
import {
  ConfiguredModelSchema,
  ReasoningEffortSchema,
  type ConfiguredModel,
} from "@harness/provider-manager/contract";
import { ProviderManagerService } from "@harness/provider-manager";
import { RpcServerService } from "@harness/rpc";
import { onScopeDispose, watch } from "reactivity";
import { z } from "zod";
import { DeepSeekCatalogContract, DiscoverDeepSeekModelsSchema } from "./contract.ts";
import { createDeepSeekProviderScope, type DeepSeekProviderOptions } from "./index.ts";

export const useDeepSeekProvider = defineSetup((options: DeepSeekProviderOptions = {}) => {
  const scope = createDeepSeekProviderScope(inject(ModelProviderManager), options);
  onScopeDispose(() => scope.dispose());
});

const DeepSeekConfigSchema = z.object({
  apiKey: z.string().trim().min(1, "Enter a DeepSeek API key."),
  baseUrl: z.string().trim().url().optional(),
  models: z.array(ConfiguredModelSchema).optional(),
  ...ProviderPricingConfigSchema.shape,
});

function toConfiguredDeepSeekModels(
  models: readonly ConfiguredModel[] | undefined,
): readonly DeepSeekModelConfig[] | undefined {
  if (!models?.length) return undefined;
  return models.map((model) => ({
    id: model.id,
    name: model.name || undefined,
    contextWindow: model.contextWindow,
    maxTokens: model.maxTokens,
    reasoning: model.reasoning ? (model.efforts?.length ? model.efforts : true) : false,
    defaultReasoning: model.defaultEffort,
    supportsReasoningEffort: model.efforts?.length ? true : undefined,
    supportsToolCalls: model.supportsToolCalls ?? true,
    inputModalities: model.vision ? [TextModality.create(), ImageModality.create()] : [TextModality.create()],
    outputModalities: [TextModality.create()],
    systemPromptUpdate: model.systemPromptUpdate,
    toolUpdate: model.toolUpdate,
  }));
}

function toEditorModel(model: DeepSeekModelConfig): ConfiguredModel {
  const contextWindow = Math.max(1, model.contextWindow ?? 131_072);
  const maxTokens = Math.min(contextWindow, Math.max(1, model.maxTokens ?? 8_192));
  const efforts = Array.isArray(model.reasoning)
    ? model.reasoning
        .map((item) => ReasoningEffortSchema.safeParse(item))
        .filter((item) => item.success)
        .map((item) => item.data)
    : undefined;
  const defaultEffort =
    typeof model.defaultReasoning === "string"
      ? ReasoningEffortSchema.safeParse(model.defaultReasoning).data
      : undefined;
  return {
    id: model.id,
    name: model.name ?? "",
    contextWindow,
    maxTokens,
    reasoning: Boolean(model.reasoning),
    efforts: efforts?.length ? efforts : undefined,
    defaultEffort,
    vision: Boolean(model.inputModalities?.some((modality) => modality.type === "image")),
    supportsToolCalls: model.supportsToolCalls ?? true,
    systemPromptUpdate: model.systemPromptUpdate,
    toolUpdate: model.toolUpdate,
  };
}

async function fetchDeepSeekCatalog(
  owner: CurrentScope,
  baseUrl?: string,
  apiKey?: string,
  signal?: AbortSignal,
): Promise<ConfiguredModel[]> {
  const catalogUrl = new URL(baseUrl ?? DEEPSEEK_DEFAULT_BASE_URL);
  catalogUrl.pathname = `${catalogUrl.pathname.replace(/\/+$/, "")}/models`;
  const scope = owner.createChild();
  try {
    scope.provideAll([
      apiKey ? createDescriptor(ApiKeyAuthService, { apiKey }) : NoAuthService,
      createDescriptor(OpenAIModelCatalogService, { url: catalogUrl.href }),
    ]);
    const timeout = AbortSignal.timeout(20_000);
    const discovered = await scope
      .get(ModelCatalogService)
      .refresh(signal ? AbortSignal.any([signal, timeout]) : timeout);
    const ids = discovered
      .map((row) =>
        typeof row === "object" && row !== null && "id" in row && typeof row.id === "string"
          ? row.id
          : "",
      )
      .filter(Boolean);
    return toDeepSeekModelConfigs(discovered, ids).map(toEditorModel);
  } finally {
    scope.dispose();
  }
}

export const useDeepSeekModelProviderDefinition = defineSetup(() => {
  const owner = inject(CurrentScope);
  const manager = inject(ModelProviderManager);
  optionalInject(RpcServerService)?.useHandlers(DeepSeekCatalogContract, {
    discover(input, { signal }) {
      const parsed = DiscoverDeepSeekModelsSchema.parse(input);
      return fetchDeepSeekCatalog(owner, parsed.baseUrl, parsed.apiKey, signal);
    },
  });
  inject(ProviderManagerService).use({
    type: "deepseek",
    name: "DeepSeek",
    schema: DeepSeekConfigSchema,
    setup(config, id) {
      let scope: Scope | undefined;
      watch(
        config,
        (next) => {
          scope?.dispose();
          scope = createDeepSeekProviderScope(manager, {
            id,
            apiKey: next.apiKey,
            baseUrl: next.baseUrl || undefined,
            models: toConfiguredDeepSeekModels(next.models),
            pricing: {
              billingMode: next.billingMode,
              rateMultiplier: next.rateMultiplier,
              currency: next.currency,
              pricingOverrides: next.pricingOverrides,
            },
          });
        },
        { immediate: true },
      );
      onScopeDispose(() => scope?.dispose());
    },
  });
});
