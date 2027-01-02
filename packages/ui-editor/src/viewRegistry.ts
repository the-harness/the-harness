import type { FsPath } from "@harness/fs";
import type { editor, languages } from "monaco-editor";
import type {
  DiffEditorMountHook,
  DiffEditorMountSource,
  EditorMountHook,
} from "./types.ts";

export class EditorViewRegistry {
  private readonly views = new Map<string, editor.IStandaloneCodeEditor>();
  private readonly hooks = new Set<EditorMountHook>();
  private readonly diffHooks = new Set<DiffEditorMountHook>();

  registerHook(hook: EditorMountHook): () => void {
    this.hooks.add(hook);
    return () => {
      this.hooks.delete(hook);
    };
  }

  registerDiffHook(hook: DiffEditorMountHook): () => void {
    this.diffHooks.add(hook);
    return () => {
      this.diffHooks.delete(hook);
    };
  }

  getView(tabId: string): editor.IStandaloneCodeEditor | undefined {
    return this.views.get(tabId);
  }

  async getDocumentSymbols(tabId: string): Promise<languages.DocumentSymbol[]> {
    const model = this.getView(tabId)?.getModel();
    if (!model) return [];
    const [{ StandaloneServices }, { ICommandService }] = await Promise.all([
      import("monaco-editor/esm/vs/editor/standalone/browser/standaloneServices.js"),
      import("monaco-editor/esm/vs/platform/commands/common/commands.js"),
    ]);
    const commands = StandaloneServices.get(ICommandService) as {
      executeCommand<T>(id: string, ...args: unknown[]): Promise<T>;
    };
    return commands.executeCommand<languages.DocumentSymbol[]>(
      "_executeDocumentSymbolProvider",
      model.uri,
    );
  }

  notifyMounted(
    path: FsPath,
    editorView: editor.IStandaloneCodeEditor,
    tabId: string,
  ): () => void {
    this.views.set(tabId, editorView);
    const cleanups: Array<() => void> = [];
    for (const hook of this.hooks) {
      const cleanup = hook(path, editorView);
      if (cleanup) cleanups.push(cleanup);
    }
    return () => {
      if (this.views.get(tabId) === editorView) this.views.delete(tabId);
      for (const cleanup of cleanups) cleanup();
    };
  }

  notifyDiffMounted(
    modifiedEditor: editor.IStandaloneCodeEditor,
    source: DiffEditorMountSource,
  ): () => void {
    const cleanups: Array<() => void> = [];
    for (const hook of this.diffHooks) {
      const cleanup = hook(modifiedEditor, source);
      if (cleanup) cleanups.push(cleanup);
    }
    return () => {
      for (const cleanup of cleanups) cleanup();
    };
  }
}
