```ts
// @harness/extensions-vscode/types
class VscodeExtensionSource extends ExtensionSource {
  readonly extensionId: string; // canonical VS Code publisher.name identifier
  readonly path: string; // extension directory path on the Harness host
}

interface VscodeCatalogEntry {
  readonly id: string;
  readonly displayName: string;
  readonly description?: string;
  readonly version: string;
  readonly publisher: string;
  readonly iconUrl?: string;
  readonly path: string;
  readonly sourceDir: string;
  readonly isBuiltin: boolean;
  readonly categories: readonly string[];
  readonly extensionDependencies: readonly string[];
  readonly extensionPack: readonly string[];
}

interface VscodeExtensionContributions {
  readonly commands: readonly { readonly command: string; readonly title: string; readonly category?: string }[];
  readonly settings: readonly { readonly key: string; readonly type?: string; readonly description?: string; readonly default?: string }[];
  readonly views: readonly { readonly container: string; readonly id: string; readonly name: string }[];
  readonly languages: readonly { readonly id: string; readonly aliases?: readonly string[]; readonly extensions?: readonly string[] }[];
  readonly themes: readonly { readonly label: string; readonly uiTheme?: string }[];
  readonly keybindings: readonly { readonly command: string; readonly key?: string; readonly mac?: string; readonly when?: string }[];
}

interface VscodeExtensionDetails {
  readonly id: string;
  readonly displayName: string;
  readonly description?: string;
  readonly version: string;
  readonly publisher: string;
  readonly iconUrl?: string;
  readonly path: string;
  readonly isBuiltin: boolean;
  readonly categories: readonly string[];
  readonly license?: string;
  readonly repository?: string;
  readonly homepage?: string;
  readonly readme?: string;
  readonly changelog?: string;
  readonly extensionDependencies: readonly string[];
  readonly extensionPack: readonly string[];
  readonly contributions: VscodeExtensionContributions;
}

interface VscodeExtensionSourceConfig {
  readonly directories: readonly string[];
  readonly defaultDirectories: readonly string[];
}

const VscodeExtensionsRpc; // listCatalog, getDetails({ id }), install({ id }), setDirectories({ directories }), resetDirectories
const VscodeExtensionsStateSync; // config: active and default scan directories

// @harness/extensions-vscode
function defaultVscodeExtensionDirs(): readonly string[]; // platform default VS Code built-in and user extension directories

class VscodeExtensionSourceService {
  readonly config: SyncedValueHost<VscodeExtensionSourceConfig>;
  createProvider(): ExtensionProvider<VscodeExtensionSource>;
  listCatalog(): Promise<readonly VscodeCatalogEntry[]>;
  getDetails(id: string): Promise<VscodeExtensionDetails>; // reads localized manifest, docs, icon, and contributions
  install(id: string): Promise<readonly string[]>; // installs target with transitive extensionDependencies and extensionPack
  setDirectories(directories: readonly string[]): void;
  resetDirectories(): void;
}

// @harness/extensions-vscode/setups
const useVscodeExtensionSourceProvider: () => void;
const useVscodeExtensionsRpcHandlers: () => void;
const useVscodeExtensionsStateSyncHandlers: () => void;

// @harness/extensions-vscode/workbench
const useVscodeCatalogDetailsTab: () => void; // Register tab renderer for previewing uninstalled local VS Code extensions
const useVscodeExtensionDetailSection: () => void; // Contribute tabbed README, contributions, dependencies, and changelog to extension details
const useVscodeExtensionsPanelSection: () => void; // Contribute Local VS Code section to Extensions panel
const useVscodeExtensionsTitleMenu: () => void; // Contribute refresh and scan-directory actions to Extensions panel title menu
const useVscodeExtensionsSettings: () => void; // Contribute VS Code extension scan directories to Extensions settings
const useVscodeExtensionDependencyGuard: () => void; // Enforce VS Code extensionDependencies on enable, disable, and uninstall
```
