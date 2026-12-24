```ts
// @harness/remote-package/types
interface RemotePackageDescriptor {
  readonly id: string;
  readonly revision: string;
  readonly dependencies?: Readonly<Record<string, string>>;
}

interface RemotePackageBundleAsset {
  readonly code: string; // base64-encoded asset bytes
  readonly contentType: string;
  readonly sha256: string;
}

interface RemotePackageBundle {
  readonly revision: string;
  readonly entry: string;
  readonly assets: Readonly<Record<string, RemotePackageBundleAsset>>;
  readonly imports: readonly string[];
  readonly css?: string;
}

type FetchBundleResult =
  | { readonly kind: "bundle"; readonly bundle: RemotePackageBundle }
  | { readonly kind: "source"; readonly entry: string; readonly revision: string };

const RemotePackageRpc; // fetchBundle, readFile, bundleRemote
```

```ts
// @harness/remote-package
interface RemotePackageEntry {
  readonly id: string;
  readonly entry: string;
  readonly revision: string;
  readonly root?: string;
}

type HarnessTransportResolver = (harnessId: string) => Promise<TransportClient | ServerTransport>;

class RemotePackageService {
  useHarnessResolver(resolve: HarnessTransportResolver): void; // Inject remote Harness channel resolver for proxied source package compilation
  register(pkg: RemotePackageEntry): () => void; // Register transferable package entry and active generation; returns unregister function
}

// @harness/remote-package/setups
function createRemotePackageServerTransport(): RootServerTransport; // Create an isolated RootServerTransport exposing only fetchBundle and readFile
function useRemotePackageHandlers(): void; // Register remote package fetch and compilation RPC endpoints
```

```ts
// @harness/remote-package/client
interface RemotePackageManifest {
  readonly entry: string;
  readonly revision: string;
  readonly hostApiKey: string;
  readonly imports: readonly string[];
}

function isRemotePackageManifestValid(
  manifest: Partial<RemotePackageManifest>,
  descriptor: RemotePackageDescriptor,
  hostApiKey: string,
  hostApi: Readonly<Record<string, string>> | undefined,
): manifest is RemotePackageManifest;

/** Extensible interface: implemented per runtime environment to cache and load verified assets */
interface RemotePackageLoader {
  loadCached?<T = unknown>(
    descriptor: RemotePackageDescriptor,
    hostApiKey: string,
    hostApi: Readonly<Record<string, string>> | undefined,
  ): Promise<T | undefined>;
  loadBundle<T = unknown>(
    descriptor: RemotePackageDescriptor,
    bundle: VerifiedRemotePackageBundle,
    hostApiKey: string,
  ): Promise<T>;
}

interface RemotePackageClientOptions {
  readonly hostApi?: Readonly<Record<string, string>>; // Host shared base version map for compatibility checks and external negotiation
  readonly harnessId?: string; // Target Harness ID
  readonly hostScope?: Scope; // Host root Scope for delegating local compilation when remote lacks build capability
  readonly loader: RemotePackageLoader;
}

class RemotePackageClient {
  constructor(options: RemotePackageClientOptions);
  load<T = unknown>(descriptor: RemotePackageDescriptor): Promise<T>; // Verify compatibility, fetch/compile, verify signature, and delegate loading to loader
}
```
