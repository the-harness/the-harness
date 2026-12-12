```ts
class NpmExtensionSource extends ExtensionSource {
  readonly spec: string;
}

const NpmExtensionsRpc; // checkUpdates, update({ id, version })
const NpmExtensionsStateSync; // updates: extension ID to available update version

interface NpmExtensionSourceOptions {
  readonly directory: string;
}

class NpmExtensionSourceService {
  readonly updates: SyncedValueHost<Readonly<Record<string, string>>>;
  createProvider(options: NpmExtensionSourceOptions): ExtensionProvider<NpmExtensionSource>;
  checkUpdates(): Promise<void>;
  update(id: string, version: string): Promise<void>;
}

// @harness/extensions-npm/setups
const useNpmExtensionSourceProvider: (options: NpmExtensionSourceOptions) => void;
const useNpmExtensionsRpcHandlers: () => void;
const useNpmExtensionsStateSyncHandlers: () => void;

// @harness/extensions-npm/workbench
const useNpmExtensionInstallMenuItem: () => void;
const useNpmExtensionCheckUpdatesMenuItem: () => void;
const useNpmExtensionUpdateMenuItem: () => void;
const useInstallNpmExtensionCommand: () => void;
```
