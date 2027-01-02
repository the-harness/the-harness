```ts
// Extensible interface: implemented by specific Provider packages and registered with ProviderManagerService.
interface ProviderDefinition<TConfig = any> {
  readonly type: string;
  readonly name: string;
  readonly schema: z.ZodType<TConfig>;
  setup(config: ComputedRef<TConfig>, id: ModelProviderId): void; // Runs synchronously in the instance EffectScope
}

interface ConfiguredProviderInfo {
  readonly id: ModelProviderId;
  readonly type: string;
  readonly name: string;
  readonly config: Record<string, unknown>;
  readonly revision: string;
}

class ProviderManagerService {
  readonly types: ComputedRef<readonly { readonly type: string; readonly name: string }[]>;
  readonly providers: ComputedRef<readonly ConfiguredProviderInfo[]>;
  use<TConfig>(definition: ProviderDefinition<TConfig>): void; // Register Provider type in current EffectScope
  mountExternal(info: ShallowRef<ConfiguredProviderInfo>): Scope | undefined; // Mount external Provider config
  save(input: SaveProviderInput): ConfiguredProviderInfo;
  remove(id: ModelProviderId, revision: string): void;
}

// @harness/provider-manager/setups
function useProviderManagerStateSyncHandlers(): void;
function useProviderManagerRpcHandlers(): void;

// @harness/provider-manager/ui
class UiProviderManagerService {
  readonly contributions: ShallowReactive<Map<string, ProviderUiContribution>>;
  readonly types: ComputedRef<readonly { readonly type: string; readonly name: string }[]>;
  readonly providers: ComputedRef<readonly ConfiguredProviderInfo[]>;
  use(type: string, contribution?: ProviderUiContribution): void;
  save(input: SaveProviderInput): Promise<ConfiguredProviderInfo>;
  remove(id: ModelProviderId, revision: string): Promise<void>;
}

// @harness/provider-manager/workbench
function useProviderManagerPanel(): void;
function useManageProvidersCommand(): void;
```
