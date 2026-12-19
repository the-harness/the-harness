import { nextTick, reactive } from "vue";
import type { TreeRevealRequest } from "../tree-reveal.ts";

export interface TreeViewState {
  readonly viewId: string;
  setVisible(visible: boolean): void;
  readonly canSelectMany?: boolean;
  selection?: string[];
  title?: string;
  description?: string;
  message?: string;
  revision: number;
  focusRevision: number;
  reveal?(
    request: TreeRevealRequest,
    locate: (index: number, parentId?: string) => Promise<string | undefined>,
  ): Promise<void>;
}

export function createMainThreadTree(onOpen?: (viewId: string) => void) {
  const views = reactive(new Map<string, TreeViewState>());
  let focusRevision = 0;

  const handle = (
    method: string,
    args: unknown[],
    onVisibility?: (viewId: string, visible: boolean) => void,
  ): boolean => {
    if (method === "tree.register") {
      const [viewId, canSelectMany, title] = args as [string, boolean?, string?];
      views.set(viewId, {
        viewId,
        setVisible(visible) {
          if (views.get(viewId) !== this) return;
          onVisibility?.(viewId, visible);
        },
        revision: 0,
        focusRevision: 0,
        canSelectMany: canSelectMany || undefined,
        title: typeof title === "string" ? title : undefined,
      });
      return true;
    }
    if (method === "tree.focus") {
      const viewId = String(args[0]);
      const view = views.get(viewId);
      if (!view) throw new Error(`Unknown tree view: ${viewId}`);
      view.focusRevision = ++focusRevision;
      onOpen?.(viewId);
      return true;
    }
    if (method === "tree.refresh") {
      const [viewId] = args as [string];
      const view = views.get(viewId);
      if (view) view.revision += 1;
      return true;
    }
    if (method === "tree.presentation") {
      const [viewId, field, value] = args as [string, unknown, unknown];
      const view = views.get(viewId);
      if (view && (field === "title" || field === "description" || field === "message")) {
        view[field] = typeof value === "string" ? value : undefined;
      }
      return true;
    }
    if (method === "tree.unregister") {
      const [viewId] = args as [string];
      views.delete(viewId);
      return true;
    }
    return false;
  };

  async function reveal(
    viewId: string,
    request: TreeRevealRequest,
    locate: (index: number, parentId?: string) => Promise<string | undefined>,
  ): Promise<void> {
    const view = views.get(viewId);
    if (!view || view.revision !== request.revision) return;
    onOpen?.(viewId);
    await nextTick();
    if (views.get(viewId) === view && view.revision === request.revision) {
      await view.reveal?.(request, locate);
    }
  }

  return { views, handle, reveal };
}

export interface TreeExpansionChange {
  readonly id: string;
  readonly expanded: boolean;
}
