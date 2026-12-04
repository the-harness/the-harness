declare module "monaco-editor/esm/vs/platform/commands/common/commands.js";
declare module "monaco-editor/esm/vs/editor/standalone/browser/standaloneServices.js";

declare module "monaco-editor/esm/vs/editor/contrib/snippet/browser/snippetController2.js" {
  import type * as monaco from "monaco-editor";

  export class SnippetController2 {
    static get(editor: monaco.editor.ICodeEditor): SnippetController2 | null;
    insert(template: string | { range: monaco.Range; template: string }[], opts?: { undoStopBefore?: boolean; undoStopAfter?: boolean }): void;
  }
}
