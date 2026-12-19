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
```
