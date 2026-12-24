import { getCurrentScope, onScopeDispose, shallowReactive } from "vue";

export interface FileIconOptions {
  folder?: boolean;
  expanded?: boolean;
  root?: boolean;
  isDir?: boolean;
  isExpanded?: boolean;
}

export type FileIconResolver = (
  name: string,
  options?: FileIconOptions,
) => string | undefined;

export class UiFileIconsService {
  private readonly resolvers = shallowReactive(new Set<FileIconResolver>());

  constructor() {
    if (getCurrentScope()?.active) {
      onScopeDispose(() => {
        this.resolvers.clear();
      });
    }
  }

  use(resolver: FileIconResolver): void {
    if (!getCurrentScope()?.active) {
      throw new Error("UiFileIconsService.use() requires an active EffectScope");
    }
    this.resolvers.add(resolver);
    onScopeDispose(() => {
      this.resolvers.delete(resolver);
    });
  }

  getIconClass(name: string, options?: FileIconOptions): string | undefined {
    for (const resolver of this.resolvers) {
      const result = resolver(name, options);
      if (result) return result;
    }
    return undefined;
  }
}
