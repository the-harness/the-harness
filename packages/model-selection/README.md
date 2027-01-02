```ts
const ReasoningField: FieldKey<ModelOptions, boolean | string>; // model reasoning/thinking option
const ReasoningCapabilityField: FieldKey<LlmModelInfo, { readonly supported: boolean | readonly string[]; readonly default?: boolean | string }>; // declares model reasoning capability and default
const sessionModelIdField: FieldKey<SessionDigest, ModelId>; // selected model ID for a session
const SessionModelOptionsField: FieldKey<SessionDigest, Readonly<Record<string, ModelOptionValue>>>; // extra options pinned for the session's current model
const DefaultModelOptionsField: FieldKey<Config, Readonly<Record<ModelId, Readonly<Record<string, ModelOptionValue>>>>>; // global per-model default options

// Extensible: hooks are effect-scoped
interface ModelSelectionHooks {
  readonly stream: HookSlot<ModelServiceRequest, LlmStream>; // wraps each request sent through stream(); may observe the request and its result
}

class ModelSelectionService {
  readonly hooks: ModelSelectionHooks;
  readonly models: readonly LlmModelInfo[]; // all available models in the current Scope
  ensureModels(): void; // trigger lazy model discovery when a consumer subscribes
  readonly current: ModelId | null; // currently selected model ID
  readonly model: LlmModelInfo | undefined; // metadata for the currently selected model
  readonly modelScope: Scope | undefined; // session-level DI child Scope for the selected model (with its own ModelOptions)
  select(modelId: ModelId | null): void; // updates the current model selection
  markUsed(): void; // records the current model as recently used for top-level sessions
  stream(request: ModelServiceRequest): LlmStream; // starts a streaming request using the selected model, injecting the current sessionId when omitted
}

type RecentModelRef = Readonly<{ provider: string; id: string }>;

class RecentModelsService {
  readonly models: ComputedRef<readonly RecentModelRef[]>; // most-recently-used models persisted in SQLite
  record(model: RecentModelRef): void; // records a model as most recently used
}

function sortModelsByRecent<T extends RecentModelRef>(models: readonly T[], recent: readonly RecentModelRef[] | undefined): readonly T[]; // stably sorts models with recently used ones first

// ./setups
const useModelSelectionRootStateSyncHandlers: () => void; // registers root-scope ModelSelectionStateSyncContract
const useModelSelectionSessionStateSyncHandlers: () => void; // registers session-scope ModelSelectionStateSyncContract
const useModelSelectionSessionSync: () => void; // syncs session default model and model extra options in the active session scope
const useModelSelectionSessionRpcHandlers: () => void; // registers session-scope ModelSelectionRpcContract
const useModelSelectionSubmitGuard: () => void; // rejects ChatQueueService.submit when no model is configured or selected
const useModelSelectionRecentUsageHook: () => void; // records the selected model as recently used on each AgentLoop request

// ./ui
const DefaultModelOptionsField: FieldKey<Config, Readonly<Record<ModelId, Readonly<Record<string, ModelOptionValue>>>>>; // global per-model default options
const SessionModelOptionsField: FieldKey<SessionDigest, Readonly<Record<string, ModelOptionValue>>>; // extra options pinned for the session's current model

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
