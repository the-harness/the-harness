```ts
interface ModuleLoaderOptions {
  readonly sourceRoot?: string; // set only when the host runs from source under a TS-capable module runner (Vite SSR); modules inside are imported directly instead of bundled
}

class ModuleLoaderService {
  constructor(options?: ModuleLoaderOptions);
  load<T = unknown>(entry: FsPath): Promise<T>; // Loads a local OsFsPath TS/ESM module (imported directly inside sourceRoot, otherwise bundled via @harness/bundler with host packages kept external)
}
```
