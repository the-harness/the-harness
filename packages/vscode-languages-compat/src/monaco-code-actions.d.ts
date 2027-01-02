declare module "monaco-editor/esm/vs/base/common/hierarchicalKind.js" {
  export class HierarchicalKind {
    readonly value: string;
    constructor(value: string);
  }
}

declare module "monaco-editor/esm/vs/editor/contrib/codeAction/common/types.js" {
  export const CodeActionTriggerSource: { readonly Default: string };
}

declare module "monaco-editor/esm/vs/editor/contrib/codeAction/browser/codeAction.js" {
  import type * as monaco from "monaco-editor";
  import type { HierarchicalKind } from "monaco-editor/esm/vs/base/common/hierarchicalKind.js";

  export function getCodeActions(
    registry: unknown,
    model: monaco.editor.ITextModel,
    range: monaco.IRange | monaco.ISelection,
    trigger: { type: number; triggerAction: string; filter: { includeSourceActions: boolean; include?: HierarchicalKind } },
    progress: { report(): void },
    token: monaco.CancellationToken,
  ): Promise<{
    readonly validActions: {
      readonly action: monaco.languages.CodeAction;
      resolve(token: monaco.CancellationToken): Promise<unknown>;
    }[];
    dispose(): void;
  }>;
}
