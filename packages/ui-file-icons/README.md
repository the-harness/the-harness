```ts
interface FileIconOptions {
  folder?: boolean;
  expanded?: boolean;
  root?: boolean;
  isDir?: boolean;
  isExpanded?: boolean;
}

type FileIconResolver = (name: string, options?: FileIconOptions) => string | undefined;

class UiFileIconsService {
  use(resolver: FileIconResolver): void; // Register file icon resolver in current EffectScope; auto-unregisters with Scope
  getIconClass(name: string, options?: FileIconOptions): string | undefined; // First truthy icon class from registered resolvers
}
```
