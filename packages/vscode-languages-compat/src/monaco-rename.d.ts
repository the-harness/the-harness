declare module "monaco-editor/esm/vs/editor/contrib/rename/browser/rename.js" {
  import type * as monaco from "monaco-editor";

  export function rename(
    registry: { ordered(model: monaco.editor.ITextModel): monaco.languages.RenameProvider[] },
    model: monaco.editor.ITextModel,
    position: monaco.Position,
    newName: string,
  ): Promise<monaco.languages.WorkspaceEdit & monaco.languages.Rejection>;
}
