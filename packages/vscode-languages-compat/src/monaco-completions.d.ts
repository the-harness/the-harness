declare module "monaco-editor/esm/vs/editor/contrib/suggest/browser/suggest.js" {
  import type * as monaco from "monaco-editor";

  export function provideSuggestionItems(
    registry: { orderedGroups(model: monaco.editor.ITextModel): monaco.languages.CompletionItemProvider[][] },
    model: monaco.editor.ITextModel,
    position: monaco.Position,
    options: undefined,
    context: monaco.languages.CompletionContext,
    token: monaco.CancellationToken,
  ): Promise<{
    items: {
      completion: monaco.languages.CompletionItem;
      container: monaco.languages.CompletionList;
      resolve(token: monaco.CancellationToken): Promise<unknown>;
    }[];
    disposable: monaco.IDisposable;
  }>;
}
