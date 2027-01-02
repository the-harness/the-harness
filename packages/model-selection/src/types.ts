import { brandedSchema } from "@harness/brand/zod";
import { Config } from "@harness/config/configuration";
import type { LlmModelCapability, ModelId, ModelProviderId } from "@harness/model";
import { SessionDigest } from "@harness/session-digest/types";
import { z } from "zod";

export type ModelOptionValue = boolean | string | number;

const modelOptionValueSchema: z.ZodType<ModelOptionValue> = z.union([
  z.boolean(),
  z.string(),
  z.number(),
]);

export interface ChatModelOption {
  readonly key: string;
  readonly label: string;
  readonly values?: readonly string[];
  readonly default?: ModelOptionValue;
}

export const sessionModelIdField = SessionDigest.defineField(
  "core:session:modelId",
  brandedSchema<ModelId>(z.string()),
);

export const SessionModelOptionsField = SessionDigest.defineField(
  "core:session:modelOptions",
  z.record(z.string(), modelOptionValueSchema),
);

export const DefaultModelOptionsField = Config.defineField(
  "harness:model-selection:model-options",
  z
    .record(brandedSchema<ModelId>(z.string()), z.record(z.string(), modelOptionValueSchema))
    .default({}),
);

export type ChatModelCapability = LlmModelCapability;

export interface ChatModel {
  readonly id: ModelId;
  readonly name: string;
  readonly provider: ModelProviderId;
  readonly contextWindow?: number;
  readonly maxTokens?: number;
  readonly capabilities?: readonly ChatModelCapability[];
  readonly options?: readonly ChatModelOption[];
}

export interface ModelSelectionConfigureOptions {
  readonly modelId?: ModelId | null;
  readonly options?: Readonly<Record<string, ModelOptionValue | null>>;
}

export const ModelSelectionConfigureSchema: z.ZodType<ModelSelectionConfigureOptions> = z.object({
  modelId: brandedSchema<ModelId>(z.string()).nullable().optional(),
  options: z.record(z.string(), modelOptionValueSchema.nullable()).optional(),
});

export function formatMissingModelError(hasAnyModel: boolean): string {
  return hasAnyModel
    ? "Select a model before sending a message."
    : "No model configured. Configure a model provider in Settings to send messages.";
}
