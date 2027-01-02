declare module "monaco-editor/esm/vs/editor/common/services/languageFeatures.js";
declare module "monaco-editor/esm/vs/editor/common/languages/languageConfigurationRegistry.js";
declare module "monaco-editor/esm/vs/editor/standalone/common/standaloneTheme.js";

declare module "monaco-editor/esm/vs/editor/contrib/snippet/browser/snippetController2.js" {
  import type * as monaco from "monaco-editor";

  export class SnippetController2 {
    static get(editor: monaco.editor.ICodeEditor): SnippetController2 | null;
    isInSnippet(): boolean;
  }
}
