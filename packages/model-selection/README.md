```ts
const ReasoningField: FieldKey<ModelOptions, boolean | string>; // model reasoning/thinking option
const ReasoningCapabilityField: FieldKey<LlmModelInfo, { readonly supported: boolean | readonly string[]; readonly default?: boolean | string }>; // declares model reasoning capability and default
const sessionModelIdField: FieldKey<SessionDigest, ModelId>; // selected model ID for a session
const SessionModelOptionsField: FieldKey<SessionDigest, Readonly<Record<ModelId, Readonly<Record<string, ModelOptionValue>>>>>; // per-model extra options for a session

class ModelSelectionService {
  readonly models: readonly LlmModelInfo[]; // all available models in the current Scope
  ensureModels(): void; // trigger lazy model discovery when a consumer subscribes
  readonly current: ModelId | null; // currently selected model ID
  readonly model: LlmModelInfo | undefined; // metadata for the currently selected model
  readonly modelScope: Scope | undefined; // session-level DI child Scope for the selected model (with its own ModelOptions)
  select(modelId: ModelId | null): void; // updates the current model selection
  stream(request: ModelServiceRequest): LlmStream; // starts a streaming request using the selected model, injecting the current sessionId when omitted
}

// ./setups
const useModelSelectionRootStateSyncHandlers: () => void; // registers root-scope ModelSelectionStateSyncContract
const useModelSelectionSessionStateSyncHandlers: () => void; // registers session-scope ModelSelectionStateSyncContract
const useModelSelectionSessionSync: () => void; // syncs session default model, preset coordination, and model extra options
const useModelSelectionSessionRpcHandlers: () => void; // registers session-scope ModelSelectionRpcContract

// ./ui
const SessionModelOptionsField: FieldKey<SessionDigest, Readonly<Record<ModelId, Readonly<Record<string, ModelOptionValue>>>>>; // per-model extra options for a session

interface SessionModelSelection {
  readonly models: ComputedRef<readonly ChatModel[]>;
  readonly selectedModel: ComputedRef<ChatModel | undefined>;
  readonly model: WritableComputedRef<ModelId | "">; // currently selected model ID
  readonly options: WritableComputedRef<Readonly<Record<string, ModelOptionValue>>>; // current model extra options
  ensureModels(): Promise<void>; // waits for initial state sync if no model is selected yet
}

class UiModelSelectionService {
  readonly models: ComputedRef<readonly ChatModel[]>;
  readonly selectedModel: ComputedRef<ChatModel | undefined>;
  readonly model: WritableComputedRef<ModelId | "">;
  ensureModels(): Promise<void>; // waits for initial state sync if no model is selected yet
  forSession(sessionId: SessionId): SessionModelSelection;
}

// ./workbench
function useModelPickerSlot(): void; // registers the Composer left-side model picker slot
```
