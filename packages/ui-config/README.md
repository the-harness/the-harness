```ts
const ConfigStages: {
  readonly Defaults: unique symbol;
  readonly Preset: unique symbol;
  readonly User: unique symbol;
  readonly Workspace: unique symbol;
  readonly Session: unique symbol;
};

const DEFAULT_STAGE_ORDER: readonly symbol[];

class Config extends ExtensibleFields {} // Extensible config container; modules define strongly-typed FieldKeys via Config.defineField()

function createStorageConfigLayer(
  storage: UiStorageService,
  scope: readonly string[],
  storageKey: string,
): Config; // Create a persistent Config layer backed by UiStorageService and CrossTabSync

class UiConfigService {
  constructor(stageOrder?: readonly symbol[]); // Defaults to DEFAULT_STAGE_ORDER; auto-mounts persistent User layer when UiStorageService is present
  useLayer(layer: Config, stage?: symbol): void; // Mount config layer in current EffectScope; auto-removed with Scope
  has<TValue>(key: FieldKey<Config, TValue>): boolean;
  get<TValue>(key: FieldKey<Config, TValue>): TValue | undefined; // Lazily resolved and deep-merged according to stageOrder
}

function resolveConfiguration(
  snapshot: ConfigurationSnapshot,
  key: string,
  languageId?: string,
): unknown; // Layered resolution shared between browser and worker
```
