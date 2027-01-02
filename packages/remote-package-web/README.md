# @harness/remote-package-web

```ts
export interface WebRemotePackageClientOptions {
  readonly hostApi?: Readonly<Record<string, string>>;
  readonly harnessId?: string;
  readonly hostScope?: Scope;
}

export class WebRemotePackageClient extends RemotePackageClient {
  constructor(options?: WebRemotePackageClientOptions);
  load<T = unknown>(descriptor: RemotePackageDescriptor): Promise<T>; // Load browser ESM module via CacheStorage and Service Worker and manage style lifecycle
}

// @harness/remote-package-web/vite
export interface ExtensionImportsOptions {
  readonly appDir: string;
  readonly entryFiles?: readonly string[];
  readonly mainEntry?: string;
}

export function extensionImports(options: ExtensionImportsOptions): Plugin[]; // Vite plugins for virtual:harness-host-api and web extension importmaps
```
