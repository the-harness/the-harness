```ts
class VscodeTextEditor {
  readonly isReadonly: boolean; // 当前 Monaco 编辑器是否只读。
  readonly document: VscodeTextDocument;
  readonly isFocused: boolean; // 当前 Monaco 文本输入具有焦点
  readonly viewColumn: number | undefined; // Workbench tab group column; undefined outside a file editor tab.
  runAction(id: string, args?: unknown): Promise<void>; // 执行此编辑器的 Monaco action。
  selection: Selection;
  selections: readonly Selection[];
  edit(callback: (editBuilder: TextEditorEdit) => void): Promise<boolean>;
  applySnippetEdits(edits: readonly SnippetTextEdit[]): boolean; // 同步预检并原生应用一个文档中的 snippet 批次
  setDecorations(decorationType: TextEditorDecorationType, rangesOrOptions: readonly Range[] | readonly DecorationOptions[]): void;
  revealRange(range: Range): void;
}

class VscodeWindowCompatService {
  readonly activeTextEditor: VscodeTextEditor | undefined;
  readonly visibleTextEditors: readonly VscodeTextEditor[];
  readonly onDidChangeActiveTextEditor: Event<VscodeTextEditor | undefined>;
  readonly onDidChangeVisibleTextEditors: Event<readonly VscodeTextEditor[]>;
  readonly onDidChangeTextEditorSelection: Event<{ textEditor: VscodeTextEditor; selections: readonly Selection[] }>;
  showTextDocument(document: VscodeTextDocument | Uri, options?: TextDocumentShowOptions): Promise<VscodeTextEditor>;
  showDiff(original: Uri, modified: Uri, title?: string, options?: TextDocumentShowOptions): Promise<void>;
  createTextEditorDecorationType(options: DecorationRenderOptions): TextEditorDecorationType;
}
```
