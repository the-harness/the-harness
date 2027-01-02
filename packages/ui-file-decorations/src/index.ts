import { getCurrentScope, onScopeDispose, shallowReactive } from "vue";

export interface FileDecoration {
  badge?: string;
  badgeColor?: string;
  color?: string;
  tooltip?: string;
}

export type FileDecorationResource = { readonly uri: string; readonly owner?: string };
export type FileDecorationView = "explorer" | "tab";

export type FileDecorationResolver = (
  resource: FileDecorationResource,
  directory: boolean,
  view: FileDecorationView,
) => FileDecoration | undefined;

export class UiFileDecorationsService {
  private readonly resolvers = shallowReactive(new Set<FileDecorationResolver>());

  constructor() {
    if (getCurrentScope()?.active) {
      onScopeDispose(() => {
        this.resolvers.clear();
      });
    }
  }

  use(resolver: FileDecorationResolver): void {
    if (!getCurrentScope()?.active) {
      throw new Error("UiFileDecorationsService.use() requires an active EffectScope");
    }
    this.resolvers.add(resolver);
    onScopeDispose(() => {
      this.resolvers.delete(resolver);
    });
  }

  get(
    resource: FileDecorationResource,
    directory = false,
    view: FileDecorationView = "explorer",
  ): FileDecoration | undefined {
    for (const resolver of this.resolvers) {
      const result = resolver(resource, directory, view);
      if (result) return result;
    }
    return undefined;
  }
}
