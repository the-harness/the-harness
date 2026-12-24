```ts
// @harness/config
type ConfigStage = "defaults" | "user" | "harness" | "workspace" | "session";
const DEFAULT_STAGE_ORDER: readonly ConfigStage[];

class Config extends ExtensibleFields {} // Extensible config container; modules define strongly-typed FieldKeys via Config.defineField()

class ConfigStoreService {
  bucket(name: string): Map<string, unknown>; // Reactive writable Map backed by SQLite config_entries table
}

// @harness/config/setups
const useConfigRpcHandlers: () => void; // Register config write RPC handlers
const useConfigStreamHandlers: () => void; // Register per-bucket config stream handlers

// @harness/config/ui
class UiConfigStoreService {
  useBucket(name: string): Map<string, unknown>; // Lazily subscribe to bucket in current EffectScope; local writes update optimistically and send RPC
}

class UiConfigService {
  constructor(stageOrder?: readonly ConfigStage[]);
  useLayer(stage: ConfigStage, layer: ReadonlyMap<string, unknown>): void; // Mount reactive Map layer in current EffectScope (writable Map at "user" receives writes)
  use<TValue>(key: FieldKey<Config, TValue>): Ref<TValue>; // Reactive ref: reads merged value (falling back to schema default), writes to "user" stage
}

// @harness/config/workbench
const useConfigLayers: () => void; // Mount user, harness, and workspace SQLite config layers onto UiConfigService

// @harness/config/configuration
interface ConfigurationSnapshot {
  readonly defaults: Record<string, unknown>;
  readonly user: Record<string, unknown>;
  readonly harness?: Record<string, unknown>;
  readonly workspace: Record<string, unknown>;
}
function resolveConfiguration(snapshot: ConfigurationSnapshot, key: string, languageId?: string): unknown;
```
