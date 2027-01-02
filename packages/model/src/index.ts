// @unocss-include
import { brand, type Branded } from "@harness/brand";
import { brandedSchema } from "@harness/brand/zod";
import type {
  LlmRequest,
  LlmStream,
} from "@harness/llm";
import { ExtensibleFields, ExtensibleVariants, variant } from "@harness/variants";
import { z } from "zod";

// Extensible: providers can describe additional model capabilities by ID.
export interface LlmModelCapability {
  readonly id: string;
  readonly label: string;
  readonly icon?: string | { readonly src: string; readonly monochrome?: boolean };
}

const modalityIconSchema = z.union([
  z.string(),
  z.object({ src: z.string(), monochrome: z.boolean().optional() }),
]);

export abstract class Modality extends ExtensibleVariants.withFields({
  label: z.string().optional(),
  icon: modalityIconSchema.optional(),
}) {}

@variant("core:llm:modality:text")
export class TextModality extends Modality {}

@variant("core:llm:modality:image")
export class ImageModality extends Modality.withFields({
  label: z.string().default("Image input"),
  icon: modalityIconSchema.default("i-codicon-device-camera"),
  maxCountPerRequest: z.number().optional(),
  maxBytesPerItem: z.number().optional(),
}) {}

@variant("core:llm:modality:video")
export class VideoModality extends Modality.withFields({
  label: z.string().default("Video input"),
  icon: modalityIconSchema.default("i-codicon-device-camera-video"),
  maxCountPerRequest: z.number().optional(),
  maxBytesPerItem: z.number().optional(),
  maxDurationMs: z.number().optional(),
}) {}

@variant("core:llm:modality:audio")
export class AudioModality extends Modality.withFields({
  label: z.string().default("Audio input"),
  icon: modalityIconSchema.default("i-codicon-unmute"),
  maxCountPerRequest: z.number().optional(),
  maxBytesPerItem: z.number().optional(),
  maxDurationMs: z.number().optional(),
}) {}

@variant("core:llm:modality:pdf")
export class PdfModality extends Modality.withFields({
  label: z.string().default("PDF input"),
  icon: modalityIconSchema.default("i-codicon-file-pdf"),
  maxCountPerRequest: z.number().optional(),
  maxBytesPerItem: z.number().optional(),
  maxPages: z.number().optional(),
}) {}

export type ModelId = Branded<"ModelId">;
export type ModelProviderId = Branded<"ModelProviderId">;

export class LlmModelInfo extends ExtensibleFields {
  static create(props: {
    readonly id: ModelId;
    readonly provider: ModelProviderId;
    readonly name: string;
  }): LlmModelInfo {
    return new LlmModelInfo()
      .set(ModelIdField, props.id)
      .set(ModelProviderField, props.provider)
      .set(ModelNameField, props.name);
  }

  get id(): ModelId {
    return this.get(ModelIdField) ?? brand<ModelId>("");
  }

  get provider(): ModelProviderId {
    return this.get(ModelProviderField) ?? brand<ModelProviderId>("");
  }

  get name(): string {
    return this.get(ModelNameField) ?? "";
  }
}

export const ModelIdField = LlmModelInfo.defineField(
  "core:model:id",
  brandedSchema<ModelId>(z.string()),
);
export const ModelProviderField = LlmModelInfo.defineField(
  "core:model:provider",
  brandedSchema<ModelProviderId>(z.string()),
);
export const ModelNameField = LlmModelInfo.defineField("core:model:name", z.string());
export const ModelInputModalitiesField = LlmModelInfo.defineField(
  "core:model:input-modalities",
  z.array(Modality.schema()).readonly(),
);
export const ModelOutputModalitiesField = LlmModelInfo.defineField(
  "core:model:output-modalities",
  z.array(Modality.schema()).readonly(),
);
export const ModelContextWindowField = LlmModelInfo.defineField("core:model:context-window", z.number());
export const ModelMaxTokensField = LlmModelInfo.defineField("core:model:max-tokens", z.number());
export const ModelSupportsToolCallsField = LlmModelInfo.defineField(
  "core:model:supports-tool-calls",
  z.boolean(),
);
export const ModelAsyncToolsField = LlmModelInfo.defineField(
  "core:model:async-tools",
  z.boolean(),
);
const modelCapabilityIconSchema = z.union([
  z.string(),
  z.object({ src: z.string(), monochrome: z.boolean().optional() }),
]);
export const ModelCapabilitiesField = LlmModelInfo.defineField(
  "core:model:capabilities",
  z
    .array(
      z.object({
        id: z.string(),
        label: z.string(),
        icon: modelCapabilityIconSchema.optional(),
      }),
    )
    .readonly(),
);
export const ModelFreeformSyntaxesField = LlmModelInfo.defineField(
  "core:model:freeform-syntaxes",
  z.array(z.string()).readonly(),
);

export class ModelOptions extends ExtensibleFields {}

export const TemperatureField = ModelOptions.defineField("core:model:temperature", z.number());
export const MaxTokensField = ModelOptions.defineField("core:model:max-tokens", z.number());

// Extensible: callers and feature packages define concrete subclasses via @variant.
@variant("core:model:usage-source")
export abstract class ModelUsageSource extends ExtensibleVariants.withFields({}) {
  abstract get label(): string;
}

@variant("core:model:unknown-usage-source")
export class UnknownModelUsageSource extends ModelUsageSource {
  override get label(): string {
    return "Unknown";
  }
}

export interface ModelRequest extends LlmRequest {
  readonly model: ModelId;
  readonly options?: ModelOptions;
  readonly usageSource: ModelUsageSource;
}

export type ModelServiceRequest = Omit<ModelRequest, "model">;

export abstract class ModelService {
  abstract readonly model: LlmModelInfo | undefined;
  abstract stream(request: ModelServiceRequest): LlmStream;
}
