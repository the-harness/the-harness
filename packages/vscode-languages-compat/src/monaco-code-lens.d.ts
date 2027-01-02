declare module "monaco-editor/esm/vs/editor/contrib/codelens/browser/codelens.js" {
  import type * as monaco from "monaco-editor";

  export function getCodeLensModel(
    registry: { ordered(model: monaco.editor.ITextModel): monaco.languages.CodeLensProvider[] },
    model: monaco.editor.ITextModel,
    token: monaco.CancellationToken,
  ): Promise<{
    readonly lenses: {
      symbol: monaco.languages.CodeLens;
      provider: monaco.languages.CodeLensProvider;
    }[];
    dispose(): void;
  }>;
}
