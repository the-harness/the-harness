```ts
interface EditorDocument {
  readonly id: number; // Stable while the working copy is open, including across renames.
  readonly key: string; // path.key
  readonly path: FsPath; // Full resource address (markRaw, updated on rename).
  readonly name: string; // path.basename
  readonly displayPath: string; // path.display
  capabilities: FsCapabilities; // Conservative read-only default while offline; refreshed on connect.
  language: string; // Refreshes from installed language contributions and the first line.
  content: string;
  savedContent: string;
  mtimeMs: number;
  version?: string; // Loaded file version for conditional saves.
  size: number;
  loading: boolean;
  binary: boolean;
  tooLarge: boolean;
  offline: boolean;
  externalDeleted: boolean;
  externalChanged: boolean;
  untitled?: boolean;
  error?: string;
  errorReason?: FsErrorReason;
}

class UntitledFsPath extends FsPath {
  readonly name: string;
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
type FileOpener = (tabs: UiTabsService, input: OpenFileEditorTabInput, options?: OpenTabOptions) => Promise<TabInstance | undefined>;
type ModelEditListener = (
  document: EditorDocument,
  previousContent: string,
  event: editor.IModelContentChangedEvent,
) => void;
type PathInScopePredicate = (path: FsPath) => boolean;
interface DiffEditorMountSource {
  readonly diffEditor: editor.IStandaloneDiffEditor;
  readonly originalPath?: FsPath;
}
type DiffEditorMountHook = (
  modifiedEditor: editor.IStandaloneCodeEditor,
  source: DiffEditorMountSource,
) => (() => void) | void;

class UiEditorService {
  readonly documents: ReadonlyMap<string, EditorDocument>; // Keyed by path.key; document fields remain reactive.
  readonly previewPath: Ref<string | null>; // Document key of current preview editor.
  useScopePredicate(predicate: PathInScopePredicate): void; // Injected scope predicate for workspace symbol rename (EffectScope-bound).
  acquireModelReference(path: FsPath, monaco: MonacoApi, resource?: editor.ITextModel["uri"]): Promise<{ model: editor.ITextModel; isReadonly: boolean; dispose(): void }>; // Leases an open or unopened workspace file model with refcounted release.
  openUntitledDocument(path: FsPath, options?: { readonly language?: string; readonly content?: string }): EditorDocument;
  openDocument(path: FsPath, options?: { preview?: boolean }): Promise<EditorDocument>;
  refreshOfflineDocuments(harnessId?: HarnessId): Promise<void>; // Reconciles offline open documents without overwriting dirty drafts.
  getDocument(path: FsPath): EditorDocument | undefined;
  getDocumentById(id: number): EditorDocument | undefined;
  getEditorView(tabId: string): editor.IStandaloneCodeEditor | undefined; // Exact mounted view, including split editors.
  getDocumentSymbols(tabId: string): Promise<languages.DocumentSymbol[]>; // Uses installed Monaco language providers.
  registerDiffHook(hook: DiffEditorMountHook): () => void;
  notifyEditorMounted(path: FsPath, editor: editor.IStandaloneCodeEditor, tabId: string): () => void; // Registers a view and notifies editor hooks; dispose on unmount.
  notifyDiffMounted(modifiedEditor: editor.IStandaloneCodeEditor, source: DiffEditorMountSource): () => void;
  isDirty(path: FsPath): boolean;
  onDidEditContent(listener: ModelEditListener): () => void; // Fires after a model edit updates the working copy.
  updateContent(path: FsPath, content: string, event?: editor.IModelContentChangedEvent): void; // Pins preview and schedules IndexedDB draft persistence.
  pinDocument(path: FsPath): void;
  registerFileOpener(opener: FileOpener): () => void; // Intercepts openFileEditorTab calls for custom editors.
  registerSaveParticipant(participant: EditorSaveParticipant): () => void;
  saveDocument(path: FsPath): Promise<void>;
  renamePath(from: FsPath, to: FsPath): Promise<void>; // Single-file or folder rename; batch-migrates open docs, drafts, tabs, and watches.
  reloadDocument(path: FsPath, options?: { readonly preserveDirtyDraft?: boolean }): Promise<void>;
  setDocumentLanguage(document: EditorDocument, languageId: string): void; // Overrides language detection for this working copy.
  closeDocument(path: FsPath): void;
}

class FileEditorTabDescriptor extends TabDescriptor {
  readonly documentId: number;
  readonly path?: FsPath;
  readonly name?: string;
  readonly key: string; // `file:${path.key}`
  readonly defaultTitle: string; // `name ?? path.basename`
  readonly documentIds: readonly number[];
  readonly paths: readonly FsPath[]; // Document paths retained by the tab.
}

class DiffEditorTabDescriptor extends FileEditorTabDescriptor {
  readonly originalDocumentId: number;
  readonly originalPath?: FsPath;
  readonly key: string; // `diff:${originalPath.key}:${path.key}`
  readonly documentIds: readonly number[];
  readonly paths: readonly FsPath[];
}

function openFileEditorTab(
  tabs: UiTabsService,
  editor: UiEditorService,
  input: { path: FsPath; preview?: boolean; defaultEditor?: boolean },
  options?: OpenTabOptions,
): Promise<TabInstance>;

function openDiffEditorTab(
  tabs: UiTabsService,
  editor: UiEditorService,
  input: {
    original: FsPath | { path: FsPath };
    modified: FsPath | { path: FsPath };
    title?: string;
    preserveFocus?: boolean;
    preview?: boolean;
  },
): Promise<void>;

function bindFileEditorTab(
  tabs: UiTabsService,
  editor: UiEditorService,
  tab: TabInstance<FileEditorTabDescriptor>,
  doc: EditorDocument,
  documents?: readonly EditorDocument[],
): void;

const useEditorGatewaySync: () => void; // Reconciles offline open documents when a gateway harness connects.
const useEditorTabRenderers: () => void; // Registers FileEditorTabDescriptor and DiffEditorTabDescriptor tab renderers.
const useEditorQuickAccess: () => void; // Registers "@" (Go to Symbol) and ":" (Go to Line) Quick Access providers.
```
