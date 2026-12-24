```ts
// @harness/vscode-config
type VscodeConfigTarget = "user" | "harness" | "workspace";

interface WorkspaceSettings {
  readonly values: ReadonlyMap<string, unknown>;
  set(key: string, value: unknown): Promise<void>; // Serialized JSONC read-modify-write; undefined deletes the key
}

interface VscodeConfigView {
  readonly snapshot: ComputedRef<ConfigurationSnapshot>;
  get<T = unknown>(key: string, defaultValue?: T, languageId?: string): T | undefined;
  set(key: string, value: unknown, target?: VscodeConfigTarget): Promise<void>;
}

class VscodeConfigService implements VscodeConfigView {
  readonly snapshot: ComputedRef<ConfigurationSnapshot>;
  useDefaults(defaults: Record<string, unknown>): void; // Register defaults in current EffectScope
  useUser(values: Map<string, unknown>): void; // Bind global user settings map
  useHarness(harnessId: HarnessId, values: Map<string, unknown>): void; // Bind machine/harness settings map
  useWorkspace(root: OsFsPath, settings: WorkspaceSettings): void; // Bind workspace .vscode/settings.json adapter
  forWorkspace(root: OsFsPath): VscodeConfigView; // Isolated view bound to root and root.harnessId
  get<T = unknown>(key: string, defaultValue?: T, languageId?: string): T | undefined;
  set(key: string, value: unknown, target?: VscodeConfigTarget): Promise<void>;
}

// @harness/vscode-config/workspace-settings
function useWorkspaceSettings(options: UseWorkspaceSettingsOptions): WorkspaceSettings; // .vscode/settings.json adapter with JSONC editing and dirty/syntax guards (EffectScope-bound)

// @harness/vscode-config/workbench
const useVscodeConfigLayers: () => void; // Mount user, harness, and .vscode/settings.json workspace layers onto VscodeConfigService
```
