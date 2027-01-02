declare module "monaco-editor/esm/vs/editor/contrib/inlayHints/browser/inlayHints.js" {
  import type * as monaco from "monaco-editor";

  export class InlayHintsFragments {
    static create(
      registry: { ordered(model: monaco.editor.ITextModel): monaco.languages.InlayHintsProvider[] },
      model: monaco.editor.ITextModel,
      ranges: readonly monaco.Range[],
      token: monaco.CancellationToken,
    ): Promise<InlayHintsFragments>;
    readonly items: { readonly hint: monaco.languages.InlayHint }[];
    dispose(): void;
  }
}
