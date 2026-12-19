# @harness/remote-package-node

```ts
export interface NodeRemotePackageHostModule {
  readonly version: string;
  readonly exports: Record<string, unknown>;
}

export interface NodeRemotePackageClientOptions {
  readonly hostModules?: Readonly<Record<string, NodeRemotePackageHostModule>>;
  readonly cacheDir?: string;
  readonly harnessId?: string;
  readonly hostScope?: Scope;
}

export class NodeRemotePackageClient extends RemotePackageClient {
  constructor(options?: NodeRemotePackageClientOptions);
  load<T = unknown>(descriptor: RemotePackageDescriptor): Promise<T>; // Cache to disk, inject host modules via node:module registerHooks, and dynamically import()
}
```
