import { brandedSchema } from "@harness/brand/zod";
import type { ModelId, ModelProviderId } from "@harness/model";
import { ProviderPricingConfigSchema, type ProviderPricingConfig } from "@harness/model-pricing/token-rate";
import { defineRpcContract, rpc } from "@harness/rpc";
import { z } from "zod";

export const providerProtocols = {
  "anthropic-messages": "Anthropic Messages",
  "openai-completions": "OpenAI Chat Completions",
  "openai-responses": "OpenAI Responses",
  "azure-openai-responses": "Azure OpenAI Responses",
  "google-generative-ai": "Google Gemini",
  "google-vertex": "Google Vertex AI",
  "bedrock-converse-stream": "AWS Bedrock Converse",
  "mistral-conversations": "Mistral",
} as const;
export const ProviderProtocolSchema = z.enum(Object.keys(providerProtocols) as (keyof typeof providerProtocols)[]);
export type ProviderProtocol = z.infer<typeof ProviderProtocolSchema>;

const HttpUrlSchema = z.string().trim().max(2048).refine((value) => {
  const url = URL.parse(value);
  return url !== null && (url.protocol === "http:" || url.protocol === "https:") &&
    !url.username && !url.password && !url.hash;
}, "Enter an HTTP or HTTPS URL without credentials or a fragment.");
const apiKey = z.string().trim().max(4096);
export const ReasoningEffortSchema = z.enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
export const ConfiguredModelSchema = z.object({
  id: brandedSchema<ModelId>(z.string().trim().min(1, "Enter a model ID.").max(300)),
  name: z.string().trim().max(200),
  protocolOverride: ProviderProtocolSchema.optional(),
  contextWindow: z.number().int().positive().max(100_000_000),
  maxTokens: z.number().int().positive().max(100_000_000),
  reasoning: z.boolean(),
  efforts: z.array(ReasoningEffortSchema).optional(),
  defaultEffort: ReasoningEffortSchema.optional(),
  vision: z.boolean(),
  supportsToolCalls: z.boolean().optional(),
  freeformSyntaxes: z.array(z.string()).optional(),
  asyncTools: z.boolean().optional(),
  systemPromptUpdate: z.enum(["in-history", "leading-only"]).optional(),
  toolUpdate: z.enum(["in-history", "addition-only"]).optional(),
}).refine((model) => model.maxTokens <= model.contextWindow, {
  error: "Output limit must fit within the context window.",
});

export const ProviderConnectionSchema = z.object({
  protocol: ProviderProtocolSchema,
  catalogUrl: HttpUrlSchema.optional(),
  baseUrl: HttpUrlSchema.refine((value) => !URL.parse(value)?.search, {
    error: "The API base URL must not contain a query string.",
  }),
});

export function usesAutomaticModelCatalog(options: {
  readonly baseUrl: string;
  readonly catalogUrl?: string;
  readonly autoDiscover?: boolean;
}): boolean {
  return options.autoDiscover === true;
}

export const PiAiConfigSchema = ProviderConnectionSchema.extend({
  apiKey: apiKey.optional(),
  autoDiscover: z.boolean().optional(),
  deductRelayCacheFromInput: z.boolean().optional(),
  ...ProviderPricingConfigSchema.shape,
  models: z.array(ConfiguredModelSchema).max(1000)
    .refine((models) => new Set(models.map((model) => model.id)).size === models.length, {
      error: "Model IDs must be unique within a provider.",
    })
    .default([]),
});

export const DiscoverModelsSchema = ProviderConnectionSchema.extend({
  apiKey: apiKey.optional(),
});

export type ConfiguredModel = z.infer<typeof ConfiguredModelSchema>;
export type PiAiConfig = z.infer<typeof PiAiConfigSchema>;
export type DiscoverModels = z.infer<typeof DiscoverModelsSchema>;

export interface ProviderSummary {
  readonly id: ModelProviderId;
  readonly name: string;
  readonly protocol: ProviderProtocol;
  readonly baseUrl: string;
  readonly catalogUrl?: string;
  readonly autoDiscover?: boolean;
  readonly deductRelayCacheFromInput?: boolean;
  readonly pricing?: ProviderPricingConfig;
  readonly models: readonly ConfiguredModel[];
  readonly revision: string;
  readonly hasApiKey: boolean;
}

export const PiAiCatalogContract = defineRpcContract("piAiCatalog", {
  discover: rpc.call(DiscoverModelsSchema, z.array(ConfiguredModelSchema)),
});
