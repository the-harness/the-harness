declare module "monaco-editor/esm/vs/editor/common/languageSelector.js" {
  import type { languages } from "monaco-editor";

  type SelectorUri = { readonly scheme: string; readonly fsPath: string };

  export function score(
    selector: languages.LanguageSelector,
    candidateUri: SelectorUri,
    candidateLanguage: string,
    candidateIsSynchronized: boolean,
    candidateNotebookUri?: SelectorUri,
    candidateNotebookType?: string,
  ): number;
}

declare module "monaco-editor/esm/vs/platform/contextkey/common/contextkey.js" {
  interface ContextKeyExpression {
    evaluate(context: { getValue<T>(key: string): T | undefined }): boolean;
  }

  export const ContextKeyExpr: {
    deserialize(serialized: string | null | undefined): ContextKeyExpression | undefined;
  };
}
