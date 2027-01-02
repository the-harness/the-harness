```ts
interface TextEditorDiffChange {
  readonly original: { readonly startLineNumber: number; readonly endLineNumberExclusive: number };
  readonly modified: { readonly startLineNumber: number; readonly endLineNumberExclusive: number };
  readonly kind: number;
}

interface TextEditorDiffInformation {
  readonly documentVersion: number;
  readonly original?: Uri;
  readonly modified: Uri;
  readonly changes: readonly TextEditorDiffChange[];
  readonly isStale: boolean;
}

class VscodeTextEditor {
  readonly isReadonly: boolean; // Whether the current Monaco editor is read-only.
  readonly document: VscodeTextDocument;
  readonly isFocused: boolean; // Whether the current Monaco text input has focus
  readonly viewColumn: number | undefined; // Workbench tab group column; undefined outside a file editor tab.
  readonly diffInformation: readonly TextEditorDiffInformation[] | undefined; // Diff changes when mounted in a diff editor.
  runAction(id: string, args?: unknown): Promise<void>; // Execute Monaco action on this editor.
  selection: Selection;
  selections: readonly Selection[];
  edit(callback: (editBuilder: TextEditorEdit) => void): Promise<boolean>;
  applySnippetEdits(edits: readonly SnippetTextEdit[]): boolean; // Synchronously preflight and natively apply a batch of snippet edits in a document
  setDecorations(decorationType: TextEditorDecorationType, rangesOrOptions: readonly Range[] | readonly DecorationOptions[]): void;
  revealRange(range: Range): void;
}

class VscodeWindowCompatService {
  readonly activeTextEditor: VscodeTextEditor | undefined;
  readonly visibleTextEditors: readonly VscodeTextEditor[];
  readonly onDidChangeActiveTextEditor: Event<VscodeTextEditor | undefined>;
  readonly onDidChangeVisibleTextEditors: Event<readonly VscodeTextEditor[]>;
  readonly onDidChangeTextEditorViewColumn: Event<{ textEditor: VscodeTextEditor; viewColumn: number | undefined }>;
  readonly onDidChangeTextEditorSelection: Event<{ textEditor: VscodeTextEditor; selections: readonly Selection[] }>;
  readonly onDidChangeTextEditorDiffInformation: Event<{ readonly textEditor: VscodeTextEditor; readonly diffInformation: readonly TextEditorDiffInformation[] | undefined }>;
  registerVirtualDocumentResolver(resolver: (uri: Uri) => Promise<{ owner: string; documentId: string; snapshot: TextDocumentSnapshot } | undefined>): () => void;
  showTextDocument(document: VscodeTextDocument | Uri, options?: TextDocumentShowOptions | number, preserveFocus?: boolean): Promise<VscodeTextEditor>;
  showDiff(original: Uri, modified: Uri, title?: string, options?: TextDocumentShowOptions): Promise<void>;
  showVirtualDiff(owner: string, original: VirtualDiffSide, modified: VirtualDiffSide, title: string | undefined, options?: TextDocumentShowOptions, onCloseVirtual?: (documentId: string, uri: TextDocumentSnapshot["uri"]) => void): Promise<void>;
  createTextEditorDecorationType(options: DecorationRenderOptions): TextEditorDecorationType;
}
```
