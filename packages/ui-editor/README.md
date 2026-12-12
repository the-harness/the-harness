```ts
interface EditorDocument {
  readonly id: number; // Stable while the working copy is open.
  readonly path: string;
  readonly root: string;
  readonly relativePath: string;
  readonly name: string;
  language: string; // Refreshes from installed language contributions and the first line.
  content: string;
  savedContent: string;
  mtimeMs: number;
  size: number;
  loading: boolean;
  binary: boolean;
  tooLarge: boolean;
  externalDeleted: boolean;
  externalChanged: boolean;
  error?: string;
}

interface EditorLanguageSettings {
  readonly options?: Record<string, unknown>; // Monaco editor options without the `editor.` prefix.
  readonly eol?: string;
  readonly diffOptions?: Record<string, unknown>; // Monaco diff options without the `diffEditor.` prefix.
}

const FilesEolField: FieldKey<Config, string>;
const DiffEditorOptionsField: FieldKey<Config, Record<string, unknown>>;
const EditorOptionsField: FieldKey<Config, Record<string, unknown>>;
const EditorLanguageSettingsField: FieldKey<Config, Record<string, EditorLanguageSettings>>; // Keyed by language id; wins over the base fields from any stage.

function ensureMonacoWorkers(): void; // Initializes Monaco workers for browser editors.

function inferLanguage(filePath: string, firstLine?: string): string;

type EditorSaveParticipant = (document: EditorDocument) => void | Promise<void>;
type ModelEditListener = (
  document: EditorDocument,
  previousContent: string,
  event: editor.IModelContentChangedEvent,
) => void;

class UiEditorService {
  readonly documents: ReadonlyMap<string, EditorDocument>;
  readonly previewPath: Ref<string | null>;
  openDocument(
    root: string,
    relativePath: string,
    options?: { preview?: boolean },
  ): Promise<EditorDocument>;
  getDocument(path: string): EditorDocument | undefined;
  getDocumentById(id: number): EditorDocument | undefined;
  getEditorView(tabId: string): editor.IStandaloneCodeEditor | undefined; // Exact mounted view, including split editors.
  getDocumentSymbols(tabId: string): Promise<languages.DocumentSymbol[]>; // Uses installed Monaco language providers.
  notifyEditorMounted(path: string, editor: editor.IStandaloneCodeEditor, tabId: string): () => void; // Registers a view and notifies editor hooks; dispose on unmount.
  isDirty(pathOrDocument: string | EditorDocument): boolean;
  onDidEditContent(listener: ModelEditListener): () => void; // Fires after a model edit updates the working copy.
  updateContent(path: string, content: string, event?: editor.IModelContentChangedEvent): void; // Pins the preview. Pass an event only if it applies to the previous content.
  pinDocument(path: string): void;
  registerSaveParticipant(participant: EditorSaveParticipant): () => void;
  saveDocument(path: string): Promise<void>;
  renameDocument(root: string, oldRelativePath: string, newRelativePath: string): Promise<void>; // Moves a working copy after the file is renamed.
  reloadDocument(path: string): Promise<void>;
  setDocumentLanguage(document: EditorDocument, languageId: string): void; // Overrides language detection for this working copy.
  closeDocument(path: string): void;
}

class FileEditorTabDescriptor extends TabDescriptor {
  readonly documentId: number;
  readonly name: string;
  constructor(input?: { documentId: number; name: string; pinned?: boolean });
  readonly key: string;
  readonly defaultTitle: string;
  readonly documentIds: readonly number[]; // Working copies retained by the tab.
}

class DiffEditorTabDescriptor extends FileEditorTabDescriptor {
  readonly originalDocumentId: number;
  constructor(input?: { originalDocumentId: number; documentId: number; name: string; pinned?: boolean });
  readonly key: string;
  readonly documentIds: readonly number[];
}

function openFileEditorTab(
  tabs: UiTabsService,
  editor: UiEditorService,
  input: { root: string; relativePath: string; preview?: boolean },
): Promise<void>; // Opens a view of the stable working copy.

function openDiffEditorTab(
  tabs: UiTabsService,
  editor: UiEditorService,
  input: {
    original: { root: string; relativePath: string };
    modified: { root: string; relativePath: string };
    title?: string;
    preserveFocus?: boolean;
    preview?: boolean;
  },
): Promise<void>; // Compares working copies with an editable modified side.
```
