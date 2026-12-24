import { brandedSchema } from "@harness/brand/zod";
import type { ModelId, ModelProviderId } from "@harness/model";
import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { z } from "zod";

export const ProviderTypeInfoSchema = z.object({
  type: z.string().trim().min(1),
  name: z.string().trim().min(1),
});
export type ProviderTypeInfo = z.infer<typeof ProviderTypeInfoSchema>;

export const ReasoningEffortSchema = z.enum(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
export const ConfiguredModelSchema = z.object({
  id: brandedSchema<ModelId>(z.string().trim().min(1, "Enter a model ID.").max(300)),
  name: z.string().trim().max(200),
  protocolOverride: z.string().trim().min(1).optional(),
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
export type ConfiguredModel = z.infer<typeof ConfiguredModelSchema>;

export const ConfiguredProviderInfoSchema = z.object({
  id: brandedSchema<ModelProviderId>(z.string().trim().min(1)),
  type: z.string().trim().min(1),
  name: z.string().trim().min(1),
  config: z.record(z.string(), z.unknown()),
  revision: z.string(),
});
export type ConfiguredProviderInfo = z.infer<typeof ConfiguredProviderInfoSchema>;

export const SaveProviderInputSchema = z.object({
  id: brandedSchema<ModelProviderId>(z.string().trim().min(1)).optional(),
  type: z.string().trim().min(1),
  name: z.string().trim().min(1, "Enter a provider name.").max(200),
  config: z.record(z.string(), z.unknown()),
  revision: z.string().optional(),
});
export type SaveProviderInput = z.infer<typeof SaveProviderInputSchema>;

export const RemoveProviderInputSchema = z.object({
  id: brandedSchema<ModelProviderId>(z.string().trim().min(1)),
  revision: z.string(),
});

export const ProviderManagerContract = defineRpcContract("providerManager", {
  save: rpc.call(SaveProviderInputSchema, ConfiguredProviderInfoSchema),
  remove: rpc.call(RemoveProviderInputSchema, z.void()),
});

export const ProviderManagerStateSyncContract = defineStateSyncContract("providerManager", {
  types: stateSync.value(z.array(ProviderTypeInfoSchema).readonly()),
  providers: stateSync.value(z.array(ConfiguredProviderInfoSchema).readonly()),
});

export const RemoteExecutionTargetSchema = z.enum(["remote", "host"]);
export type RemoteExecutionTarget = z.infer<typeof RemoteExecutionTargetSchema>;

export const RemoteHostProviderSummarySchema = z.object({
  id: brandedSchema<ModelProviderId>(z.string()),
  hostProviderId: brandedSchema<ModelProviderId>(z.string()),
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
    z.object({ id: brandedSchema<ModelProviderId>(z.string()), execution: RemoteExecutionTargetSchema }),
    z.void(),
  ),
});

export const RemoteHostProvidersStateSyncContract = defineStateSyncContract("remoteHostProviders", {
  revision: stateSync.value(z.string()),
});
