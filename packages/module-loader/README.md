```ts
class ModuleLoaderService {
  load<T = unknown>(entry: FsPath): Promise<T>; // Load a local OsFsPath TS/ESM module through the host runtime's native import() (reusing the active Vite SSR runner & DiHmrPlugin when running under Vite)
}
```
