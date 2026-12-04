import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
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

const id = z.string().trim().min(1).max(200).regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/, {
  error: "Use letters, numbers, dots, colons, underscores or hyphens for the provider ID.",
});
const HttpUrlSchema = z.string().trim().max(2048).refine((value) => {
  const url = URL.parse(value);
  return url !== null && (url.protocol === "http:" || url.protocol === "https:") &&
    !url.username && !url.password && !url.hash;
}, "Enter an HTTP or HTTPS URL without credentials or a fragment.");
const apiKey = z.string().trim().max(4096);
export const ReasoningEffortSchema = z.enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
export const ConfiguredModelSchema = z.object({
  id: z.string().trim().min(1, "Enter a model ID.").max(300),
  name: z.string().trim().max(200),
  protocolOverride: ProviderProtocolSchema.optional(),
  contextWindow: z.number().int().positive().max(100_000_000),
  maxTokens: z.number().int().positive().max(100_000_000),
  reasoning: z.boolean(),
  efforts: z.array(ReasoningEffortSchema).optional(),
  defaultEffort: ReasoningEffortSchema.optional(),
  vision: z.boolean(),
  supportsToolCalls: z.boolean().optional(),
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

const configuration = ProviderConnectionSchema.extend({
  id,
  name: z.string().trim().min(1, "Enter a provider name.").max(200),
  autoDiscover: z.boolean().optional(),
  models: z.array(ConfiguredModelSchema).max(1000)
    .refine((models) => new Set(models.map((model) => model.id)).size === models.length, {
      error: "Model IDs must be unique within a provider.",
    }),
}).refine((provider) => provider.models.length > 0 || usesAutomaticModelCatalog(provider), {
  path: ["models"],
  error: "Add at least one model or enable automatic catalog loading.",
});
export const ProviderSummarySchema = configuration.safeExtend({
  revision: z.string(),
  hasApiKey: z.boolean(),
});
const existingProvider = z.object({ id, revision: z.string() });
export const SaveProviderSchema = configuration.safeExtend({
  revision: z.string().optional(),
  apiKey: apiKey.optional(),
});
export const DiscoverModelsSchema = ProviderConnectionSchema.extend({
  existing: existingProvider.optional(),
  apiKey: apiKey.optional(),
});
export type ConfiguredModel = z.infer<typeof ConfiguredModelSchema>;
export type ProviderSummary = z.infer<typeof ProviderSummarySchema>;
export type SaveProvider = z.infer<typeof SaveProviderSchema>;
export type DiscoverModels = z.infer<typeof DiscoverModelsSchema>;

export const ModelProvidersContract = defineRpcContract("modelProviders", {
  list: rpc.call(z.void(), z.array(ProviderSummarySchema).readonly()),
  save: rpc.call(SaveProviderSchema, ProviderSummarySchema),
  remove: rpc.call(existingProvider, z.void()),
  discover: rpc.call(DiscoverModelsSchema, z.array(ConfiguredModelSchema)),
});

export const ModelProvidersStateSyncContract = defineStateSyncContract("modelProviders", {
  revision: stateSync.value(z.string()),
});

export const RemoteExecutionTargetSchema = z.enum(["remote", "host"]);
export type RemoteExecutionTarget = z.infer<typeof RemoteExecutionTargetSchema>;

export const RemoteHostProviderSummarySchema = z.object({
  id: z.string(),
  hostProviderId: z.string(),
  name: z.string(),
  baseUrl: z.string().optional(),
  modelCount: z.number().int().nonnegative(),
  execution: RemoteExecutionTargetSchema,
  configurable: z.boolean(),
});
export type RemoteHostProviderSummary = z.infer<typeof RemoteHostProviderSummarySchema>;

export const RemoteHostProvidersContract = defineRpcContract("remoteHostProviders", {
  list: rpc.call(z.void(), z.array(RemoteHostProviderSummarySchema).readonly()),
  setExecution: rpc.call(
    z.object({ id: z.string(), execution: RemoteExecutionTargetSchema }),
    z.void(),
  ),
});

export const RemoteHostProvidersStateSyncContract = defineStateSyncContract("remoteHostProviders", {
  revision: stateSync.value(z.string()),
});
