```ts
// Extensible source variant; source packages register source types via @variant.
// @harness/extensions/types
abstract class ExtensionSource extends ExtensibleVariants {
  abstract label(): string;
  abstract reference(): string; // directory or package locator for display
  abstract icon(): string; // icon class name
}

// Built-in core source.
class FolderExtensionSource extends ExtensionSource {
  readonly path: FsPath; // extension package directory
}

interface ExtensionInfo {
  id: string;
  name: string;
  description?: string;
  version: string;
  dependencies?: Record<string, string>;
  iconUrl?: string;
  source: ExtensionSource;
  enabled: boolean;
  activeVersion?: string;
  activeEntries?: Record<string, string>; // active extra entry names to active revision
  state: "loading" | "enabled" | "disabled" | "failed";
  error?: string;
}

interface ExtensionModule {
  setup(): void; // exported as a named function; runs synchronously in the extension Scope, may call inject() and onScopeDispose()
}

const ExtensionsRpc; // install, enable, disable, refresh, uninstall
const ExtensionsStateSync; // extensions: read-only extension list
```

```ts
// @harness/extensions
interface ExtensionPackage<S extends ExtensionSource = ExtensionSource> {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly version: string;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly iconUrl?: string;
  readonly source: S;
  readonly root: FsPath; // extension package directory
  readonly entry?: FsPath; // server entry
}

// Extensible: host implementation for a source variant.
interface ExtensionProvider<S extends ExtensionSource = ExtensionSource> {
  readonly source: abstract new (...args: any[]) => S; // source variant class handled
  install(source: S): Promise<ExtensionPackage<S>>; // fetches the extension package and reads its manifest
  refresh?(pkg: ExtensionPackage<S>): Promise<ExtensionPackage<S>>; // re-resolves before enable or refresh; reuses existing package if omitted
  mount?(pkg: ExtensionPackage<S>): void; // mounts a non-JS-entry extension in the extension EffectScope; defaults to loading pkg.entry
  remove?(pkg: ExtensionPackage<S>): Promise<void>; // cleans up files managed by the source
}

function readExtensionPackage<S extends ExtensionSource>(directory: FsPath, source: S): Promise<ExtensionPackage<S>>; // reads and validates the extension manifest
const extensionNamePattern: RegExp;

// Extensible: host-side resolver and loader for optional package subpath entries.
interface ExtensionEntryLoader {
  readonly conditions: readonly string[]; // used to resolve conditional exports
  load?(path: FsPath): unknown; // loads the resolved file (may return a Promise); passes file path directly if omitted
  mount?(id: string, value: unknown, revision: string, root: FsPath): void; // mounts the entry in the extension EffectScope (may use onScopeDispose())
}

interface ExtensionServiceOptions {
  readonly entries?: Readonly<Record<`./${string}`, ExtensionEntryLoader>>; // extra entries supported by the host
}

// One service registered per Harness instance in the extension management Scope.
class ExtensionService {
  constructor(options?: ExtensionServiceOptions);
  readonly extensions: ComputedRef<readonly ExtensionInfo[]>; // installed extensions and their runtime status
  useProvider<S extends ExtensionSource>(provider: ExtensionProvider<S>): void; // registers a provider in the current EffectScope; FolderExtensionSource is built-in
  readEntry(subpath: string, revision: string): unknown; // reads the active entry for a revision, or undefined if missing
  install(source: ExtensionSource): Promise<ExtensionInfo>; // installs and enables, returning the installed extension
  enable(id: string): Promise<void>;
  disable(id: string): Promise<void>;
  refresh(id: string): Promise<void>; // re-resolves via source; remounts if enabled
  replace(id: string, next: (pkg: ExtensionPackage) => Promise<ExtensionPackage>): Promise<void>; // replaces with the package returned by next; mounts if enabled, and cleans up the old package via source if root changed
  uninstall(id: string): Promise<void>;
}

// @harness/extensions/setups
function useExtensionsRpcHandlers(): void; // registers extension management RPC endpoints
function useExtensionsStateSyncHandlers(): void; // registers extension list StateSync endpoints
```

```ts
// @harness/extensions/ui
class UiExtensionClient {
  readonly extensions: ComputedRef<readonly ExtensionInfo[] | undefined>; // synced state of installed extensions
  readonly rpc: RpcClientService; // RPC channel for extension sources
  readonly stateSync: StateSyncClientService; // StateSync channel for extension sources
  install(source: ExtensionSource): Promise<ExtensionInfo>;
  enable(id: string): Promise<void>;
  disable(id: string): Promise<void>;
  refresh(id: string): Promise<void>;
  uninstall(id: string): Promise<void>;
}

interface ExtensionMenuContext {
  readonly extension: ExtensionInfo;
}

class UiExtensionsService {
  readonly extensions: ComputedRef<readonly ExtensionInfo[] | undefined>; // Synced extension list; undefined before ready
  readonly menu: Menu<ExtensionMenuContext, "primary" | "manage">; // Per-extension actions; primary renders as main button in list row and details page, others go to gear menu and secondary buttons on details page
  readonly titleMenu: Menu<void, "install" | "actions">; // Extensions panel title menu; default groups are empty
  readonly panelSections: Set<Component<{ query: string }>>; // Extra section components for Extensions panel
  readonly detailSections: Set<Component<{ extension: ExtensionInfo }>>; // Extra section components for extension details page
  readonly host?: string; // Remote host name; undefined when local
  perform(task: () => Promise<void>): Promise<void>; // Run management task and notify on failure
  isInstalling(reference: string): boolean; // Whether source reference is installing; progress shared between list and details
  isManaging(id: string): boolean; // Whether extension is enabling, disabling, refreshing, or uninstalling; shared busy state
  install(source: ExtensionSource): Promise<void>; // Install and open details
  enable(id: string): Promise<void>;
  disable(id: string): Promise<void>;
  refresh(id: string): Promise<void>;
  uninstall(id: string): Promise<void>;
  open(extension: Pick<ExtensionInfo, "id" | "name">): void; // Open details tab
}

// @harness/extensions/web
interface WebExtensionModule {
  setup(): void; // runs synchronously in the browser extension Scope
}

// @harness/extensions/workbench
function useWebExtensions(): void; // loads and unloads browser entries of enabled extensions
const useRemoteWebExtensions: (createRemotePackageClient: (harnessId: HarnessId) => Descriptor<RemotePackageClient>) => void; // Mount child extension scopes for connected non-default harnesses
const useExtensionDetailsTabRenderer: () => void; // Register extension details tab renderer
const useExtensionsPanel: () => void; // Register Extensions left panel
const useShowExtensionsCommand: () => void; // Register show-extensions command
const useFolderExtensionInstallMenu: () => void; // Contribute install-from-folder action to Extensions title menu
const useFolderExtensionReloadMenu: () => void; // Contribute Reload action to folder extension manage menu
const useInstallExtensionFolderCommand: () => void; // Register install-extension-folder command

// @harness/extensions/web-entry
const webExtensionEntry: "./web";
```
