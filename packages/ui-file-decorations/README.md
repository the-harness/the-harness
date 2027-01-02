```ts
interface FileDecoration {
  badge?: string;
  badgeColor?: string; // Independent badge CSS color
  color?: string; // CSS color
  tooltip?: string;
}

type FileDecorationResource = { readonly uri: string; readonly owner?: string };
type FileDecorationView = "explorer" | "tab";

type FileDecorationResolver = (
  resource: FileDecorationResource,
  directory: boolean,
  view: FileDecorationView,
) => FileDecoration | undefined;

class UiFileDecorationsService {
  use(resolver: FileDecorationResolver): void; // Register file decoration resolver in current EffectScope; auto-unregisters with Scope
  get(
    resource: FileDecorationResource,
    directory?: boolean,
    view?: FileDecorationView,
  ): FileDecoration | undefined; // First truthy decoration from registered resolvers
}
```
