```ts
type ModelId = Branded<"ModelId">;
type ModelProviderId = Branded<"ModelProviderId">;

// Extensible: providers can declare additional capabilities by ID.
interface LlmModelCapability {
  readonly id: string;
  readonly label: string;
  readonly icon?: string | { readonly src: string; readonly monochrome?: boolean }; // bundled icon class or image asset
}

abstract class Modality extends ExtensibleVariants {
  readonly label?: string; // label for this input modality in the capabilities list
  readonly icon?: LlmModelCapability["icon"]; // icon for this input modality
}
class TextModality extends Modality {}
class ImageModality extends Modality {
  readonly maxCountPerRequest?: number;
  readonly maxBytesPerItem?: number;
}
class VideoModality extends Modality {
  readonly maxCountPerRequest?: number;
  readonly maxBytesPerItem?: number;
  readonly maxDurationMs?: number;
}
class AudioModality extends Modality {
  readonly maxCountPerRequest?: number;
  readonly maxBytesPerItem?: number;
  readonly maxDurationMs?: number;
}
class PdfModality extends Modality {
  readonly maxCountPerRequest?: number;
  readonly maxBytesPerItem?: number;
  readonly maxPages?: number;
}

class LlmModelInfo extends ExtensibleFields {
  static create(props: { readonly id: ModelId; readonly provider: ModelProviderId; readonly name: string }): LlmModelInfo;
  readonly id: ModelId;
  readonly provider: ModelProviderId;
  readonly name: string;
}

const ModelInputModalitiesField: FieldKey<LlmModelInfo, readonly Modality[]>;
const ModelOutputModalitiesField: FieldKey<LlmModelInfo, readonly Modality[]>;
const ModelContextWindowField: FieldKey<LlmModelInfo, number>;
const ModelMaxTokensField: FieldKey<LlmModelInfo, number>;
const ModelSupportsToolCallsField: FieldKey<LlmModelInfo, boolean>;
const ModelAsyncToolsField: FieldKey<LlmModelInfo, boolean>;
const ModelCapabilitiesField: FieldKey<LlmModelInfo, readonly LlmModelCapability[]>;
const ModelFreeformSyntaxesField: FieldKey<LlmModelInfo, readonly string[]>;

class ModelOptions extends ExtensibleFields {} // extensible container for model request/selection options
const TemperatureField: FieldKey<ModelOptions, number>;
const MaxTokensField: FieldKey<ModelOptions, number>;

interface ModelRequest extends LlmRequest {
  readonly model: ModelId;
  readonly systemPrompt?: string;
  readonly tools?: readonly ToolDeclaration[];
  readonly options?: ModelOptions; // extensible model invocation options
  readonly sessionId?: string;
}

type ModelServiceRequest = Omit<ModelRequest, "model">;

abstract class ModelService {
  abstract readonly model: LlmModelInfo | undefined;
  abstract stream(request: ModelServiceRequest): LlmStream; // starts a single-turn streaming request
}
```
