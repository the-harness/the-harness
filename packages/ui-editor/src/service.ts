import { inject, optionalInject } from "@harness/di";
import {
  FsAlreadyExistsError,
  FsConflictError,
  FsError,
  FsInvalidPathError,
  FsNotFoundError,
  FsOfflineError,
  FsPath,
  FsPermissionError,
  FsService,
  type FsWatchEvent,
  type FsWriteOptions,
} from "@harness/fs";
import type { HarnessId } from "@harness/harness-identity/types";
import { UiConfigService } from "@harness/config/ui";
import { UiTabsService, type OpenTabOptions, type TabInstance } from "@harness/ui-tabs";
import { ExtensibleVariants } from "@harness/variants";
import type { editor, languages } from "monaco-editor";
import { getCurrentScope, onScopeDispose } from "reactivity";
import { markRaw, reactive, ref, shallowReadonly, type Ref } from "vue";
import { EditorLanguageSettingsField, FilesEolField } from "./config.ts";
import { EditorDocumentWatcher } from "./documentWatcher.ts";
import { EditorDraftStore } from "./draft-store.ts";
import {
  createFileEditorModelRegistry,
  fileEditorModel,
  type MonacoApi,
} from "./file-model.ts";
import { EditorLanguageRegistry } from "./languageRegistry.ts";
import {
  buildDraftRecord,
  isSameExactLocation,
  migrateTabsForRename,
  migrateUnopenedDraftsForRename,
  pathsOverlap,
  remapFsPath,
} from "./tabMigration.ts";
import {
  decodeContent,
  encodeUtf8,
  extractErrorReason,
  makeLocation,
  MAX_EDITABLE_BYTES,
  OFFLINE_CAPABILITIES,
  UntitledFsPath,
  type EditorDocument,
  type DiffEditorMountHook,
  type DiffEditorMountSource,
  type EditorMountHook,
  type EditorSaveParticipant,
  type FileOpener,
  type LanguageResolver,
  type ModelEditListener,
  type OpenEditorDocument,
  type PathInScopePredicate,
  type UiEditorServiceOptions,
} from "./types.ts";
import { EditorViewRegistry } from "./viewRegistry.ts";
import type { OpenFileEditorTabInput } from "./tabs/FileEditorTab.ts";

export class UiEditorService {
  private readonly openDocuments = reactive(new Map<string, OpenEditorDocument>());
  private readonly documentsById = reactive(new Map<number, OpenEditorDocument>());
  readonly documents: ReadonlyMap<string, EditorDocument> = shallowReadonly(this.openDocuments);
  readonly previewPath: Ref<string | null> = ref(null);

  private readonly fs = inject(FsService);
  private readonly config = inject(UiConfigService);
  private readonly filesEol = this.config.use(FilesEolField);
  private readonly languageSettings = this.config.use(EditorLanguageSettingsField);
  private readonly tabs = optionalInject(UiTabsService);
  private readonly drafts: EditorDraftStore;
  private readonly ownsDraftStore: boolean;
  private readonly saveParticipants = new Set<EditorSaveParticipant>();
  private readonly fileOpeners = new Set<FileOpener>();
  private readonly watchOwner = getCurrentScope();
  private readonly writingOps = new Set<{ readonly paths: readonly FsPath[]; readonly pending: Promise<void> }>();
  private readonly documentReads = new WeakMap<
    EditorDocument,
    { readonly epoch: number; readonly explicitDone?: Promise<void> }
  >();
  private readonly readEpochs = new WeakMap<EditorDocument, number>();
  private readonly languages = new EditorLanguageRegistry(() => this.documents.values());
  private readonly views = new EditorViewRegistry();
  private readonly watcher = new EditorDocumentWatcher({
    fs: this.fs,
    isActive: () => !this.disposed && this.watchOwner?.active !== false,
    isCurrentDocument: (doc, watchKey) =>
      this.documentsById.get(doc.id) === doc && doc.key === watchKey,
    onWatchEvent: (doc, event) => this.handleWatchEvent(doc, event),
  });
  private readonly modelEditListeners = new Set<ModelEditListener>();
  private readonly loadedDocuments = new WeakSet<EditorDocument>();
  private readonly documentModels = createFileEditorModelRegistry(this.config);
  private readonly leasedModels = new Map<
    string,
    { readonly path: FsPath; readonly model: editor.ITextModel; users: number; disposed: boolean }
  >();
  private readonly pendingLeases = new Map<
    string,
    Promise<{ readonly path: FsPath; readonly model: editor.ITextModel; users: number; disposed: boolean }>
  >();
  private scopePredicate: PathInScopePredicate | undefined;
  private nextDocumentId = 0;
  private disposed = false;

  constructor(options?: UiEditorServiceOptions) {
    if (options?.draftStore instanceof EditorDraftStore) {
      this.drafts = options.draftStore;
      this.ownsDraftStore = false;
    } else {
      this.drafts = new EditorDraftStore(options?.draftStore);
      this.ownsDraftStore = true;
    }

    const onPageHide = () => {
      void this.drafts.flush();
    };
    if (typeof window !== "undefined") {
      window.addEventListener("pagehide", onPageHide);
    }

    onScopeDispose(() => {
      this.disposed = true;
      if (typeof window !== "undefined") {
        window.removeEventListener("pagehide", onPageHide);
      }
      this.watcher.stopAll();
      for (const entry of this.leasedModels.values()) {
        entry.disposed = true;
        entry.model.dispose();
      }
      this.leasedModels.clear();
      this.pendingLeases.clear();
      if (this.ownsDraftStore) {
        this.drafts.dispose();
      }
    });
  }

  useScopePredicate(predicate: PathInScopePredicate): void {
    this.scopePredicate = predicate;
    this.pruneOutOfScopeLeases();
    onScopeDispose(() => {
      if (this.scopePredicate === predicate) {
        this.scopePredicate = undefined;
        this.pruneOutOfScopeLeases();
      }
    });
  }

  private pruneOutOfScopeLeases(): void {
    for (const [key, entry] of this.leasedModels) {
      if (!this.isPathInScope(entry.path)) {
        this.leasedModels.delete(key);
        entry.disposed = true;
        entry.model.dispose();
      }
    }
  }

  async acquireModelReference(
    path: FsPath,
    monaco: MonacoApi,
    resource?: editor.ITextModel["uri"],
  ): Promise<{ model: editor.ITextModel; isReadonly: boolean; dispose(): void }> {
    if (this.disposed || !this.isPathInScope(path)) {
      throw new Error("Model not found");
    }
    const openDoc = this.openDocuments.get(path.key);
    if (openDoc) {
      const model = this.documentModels.use(monaco, openDoc, (content, event) =>
        this.updateContent(openDoc.path, content, event),
      );
      this.documentModels.retain(openDoc.id);
      let released = false;
      return {
        model,
        isReadonly: !openDoc.capabilities.write || openDoc.offline,
        dispose: () => {
          if (released) return;
          released = true;
          this.documentModels.unretain(openDoc.id);
        },
      };
    }

    const key = path.key;
    let entry = this.leasedModels.get(key);
    if (!entry) {
      let pending = this.pendingLeases.get(key);
      if (!pending) {
        pending = (async () => {
          const res = await this.fs.read(path, { maxBytes: MAX_EDITABLE_BYTES });
          if (this.disposed || !this.isPathInScope(path)) {
            throw new Error("Model not found");
          }
          const decoded = decodeContent(res.bytes);
          if (decoded.binary || decoded.tooLarge) {
            throw new Error("Cannot preview binary or oversized file");
          }
          const firstLine = decoded.content.split(/\r?\n/, 1)[0] ?? "";
          const language = this.resolveLanguage(path.display, firstLine);
          const modelUri =
            resource ??
            monaco.Uri.from({
              scheme: "harness-lease",
              path: `/${crypto.randomUUID()}/${path.basename}`,
            });
          const model =
            monaco.editor.getModel(modelUri) ??
            monaco.editor.createModel(decoded.content, language, modelUri);
          const created = { path, model, users: 0, disposed: false };
          this.leasedModels.set(key, created);
          return created;
        })();
        this.pendingLeases.set(key, pending);
      }
      try {
        entry = await pending;
      } finally {
        if (this.pendingLeases.get(key) === pending) {
          this.pendingLeases.delete(key);
        }
      }
    }

    if (this.disposed || !this.isPathInScope(path) || entry.disposed) {
      throw new Error("Model not found");
    }

    entry.users++;
    let released = false;
    return {
      model: entry.model,
      isReadonly: true,
      dispose: () => {
        if (released) return;
        released = true;
        if (entry.disposed) return;
        if (--entry.users <= 0) {
          if (this.leasedModels.get(key) === entry) {
            this.leasedModels.delete(key);
          }
          entry.disposed = true;
          entry.model.dispose();
        }
      },
    };
  }

  isPathInScope(path: FsPath): boolean {
    return this.scopePredicate ? this.scopePredicate(path) : true;
  }

  flushDrafts(): Promise<void> {
    return this.drafts.flush();
  }

  registerLanguageResolver(resolver: LanguageResolver): () => void {
    return this.languages.register(resolver);
  }

  refreshLanguages(): void {
    this.languages.refreshAll();
  }

  setDocumentLanguage(document: EditorDocument, languageId: string): void {
    this.languages.setOverride(document, languageId);
  }

  resolveLanguage(filePath: string, firstLine = ""): string {
    return this.languages.resolve(filePath, firstLine);
  }

  registerEditorHook(hook: EditorMountHook): () => void {
    return this.views.registerHook(hook);
  }

  registerDiffHook(hook: DiffEditorMountHook): () => void {
    return this.views.registerDiffHook(hook);
  }

  notifyDiffMounted(
    modifiedEditor: editor.IStandaloneCodeEditor,
    source: DiffEditorMountSource,
  ): () => void {
    return this.views.notifyDiffMounted(modifiedEditor, source);
  }

  getEditorView(tabId: string): editor.IStandaloneCodeEditor | undefined {
    return this.views.getView(tabId);
  }

  getDocumentSymbols(tabId: string): Promise<languages.DocumentSymbol[]> {
    return this.views.getDocumentSymbols(tabId);
  }

  notifyEditorMounted(
    path: FsPath,
    editorView: editor.IStandaloneCodeEditor,
    tabId: string,
  ): () => void {
    return this.views.notifyMounted(path, editorView, tabId);
  }

  private nextReadEpoch(doc: EditorDocument): number {
    const next = (this.readEpochs.get(doc) ?? 0) + 1;
    this.readEpochs.set(doc, next);
    return next;
  }

  getDocument(path: FsPath): EditorDocument | undefined {
    return this.openDocuments.get(path.key);
  }

  getDocumentById(id: number): EditorDocument | undefined {
    return this.documentsById.get(id);
  }

  [fileEditorModel](doc: EditorDocument, monaco: MonacoApi) {
    if (this.documentsById.get(doc.id) !== doc) throw new Error("File working copy is closed");
    return this.documentModels.use(monaco, doc, (content, event) => {
      if (this.documentsById.get(doc.id) === doc) this.updateContent(doc.path, content, event);
    });
  }

  isDirty(path: FsPath): boolean {
    const doc = this.openDocuments.get(path.key);
    if (!doc || doc.binary || doc.tooLarge) return false;
    return doc.content !== doc.savedContent;
  }

  openUntitledDocument(
    path: FsPath,
    options?: { readonly language?: string; readonly content?: string },
  ): EditorDocument {
    const key = path.key;
    const existing = this.openDocuments.get(key);
    if (existing) {
      return existing;
    }
    const location = makeLocation(path);
    const content = options?.content ?? "";
    const firstLine = content.split(/\r?\n/, 1)[0] ?? "";
    const doc = reactive<OpenEditorDocument>({
      id: ++this.nextDocumentId,
      location,
      get key() {
        return this.location.key;
      },
      get path() {
        return this.location.path;
      },
      get name() {
        return this.location.name;
      },
      get displayPath() {
        return this.location.displayPath;
      },
      capabilities: Object.freeze({ read: true, write: true, watch: false, listDir: false }),
      language: options?.language ?? this.resolveLanguage(location.displayPath, firstLine),
      content,
      savedContent: "",
      mtimeMs: 0,
      version: undefined,
      size: 0,
      loading: false,
      binary: false,
      tooLarge: false,
      offline: false,
      externalDeleted: false,
      externalChanged: false,
      untitled: true,
      error: undefined,
      errorReason: undefined,
    });
    this.openDocuments.set(key, doc);
    this.documentsById.set(doc.id, doc);
    this.loadedDocuments.add(doc);
    return doc;
  }

  async openDocument(
    path: FsPath,
    options?: { preview?: boolean },
  ): Promise<EditorDocument> {
    const key = path.key;
    const pendingWrite = this.pendingWrite(path);
    if (!this.openDocuments.has(key) && pendingWrite) {
      await pendingWrite.catch(() => undefined);
      throw new Error("File location changed during an operation; reopen the current path");
    }

    const existing = this.openDocuments.get(key);
    if (existing) {
      if (options?.preview === false && this.previewPath.value === key) {
        this.previewPath.value = null;
      }
      return existing;
    }

    const location = makeLocation(path);
    const doc = reactive<OpenEditorDocument>({
      id: ++this.nextDocumentId,
      location,
      get key() {
        return this.location.key;
      },
      get path() {
        return this.location.path;
      },
      get name() {
        return this.location.name;
      },
      get displayPath() {
        return this.location.displayPath;
      },
      capabilities: OFFLINE_CAPABILITIES,
      language: this.resolveLanguage(location.displayPath),
      content: "",
      savedContent: "",
      mtimeMs: 0,
      version: undefined,
      size: 0,
      loading: true,
      binary: false,
      tooLarge: false,
      offline: false,
      externalDeleted: false,
      externalChanged: false,
      error: undefined,
      errorReason: undefined,
    });
    this.openDocuments.set(key, doc);
    this.documentsById.set(doc.id, doc);

    if (options?.preview) {
      this.previewPath.value = key;
    }

    const draft = await this.drafts.load(key);
    if (this.documentsById.get(doc.id) !== doc) {
      return doc;
    }

    const hadDraft = draft !== undefined && draft.content !== draft.savedContent;
    if (draft) {
      doc.content = draft.content;
      doc.savedContent = draft.savedContent;
      doc.version = draft.savedVersion;
      doc.mtimeMs = draft.mtimeMs;
      doc.size = encodeUtf8(draft.content).byteLength;
      this.languages.refreshDocument(doc);
      this.loadedDocuments.add(doc);
    }

    await this.syncCapabilitiesAndFetch(doc, { preserveDirtyDraft: hadDraft });
    return doc;
  }

  async refreshOfflineDocuments(harnessId?: HarnessId): Promise<void> {
    const targets = [...this.openDocuments.values()].filter(
      (doc) =>
        doc.offline &&
        (harnessId === undefined || doc.path.harnessId === harnessId),
    );
    await Promise.all(
      targets.map((doc) =>
        this.syncCapabilitiesAndFetch(doc, { preserveDirtyDraft: this.isDirty(doc.path) }),
      ),
    );
  }

  private async syncCapabilitiesAndFetch(
    doc: OpenEditorDocument,
    options?: { readonly preserveDirtyDraft?: boolean },
  ): Promise<void> {
    const startKey = doc.key;
    const isStillCurrent = () =>
      !this.disposed &&
      this.watchOwner?.active !== false &&
      this.openDocuments.get(startKey) === doc;

    doc.loading = true;
    try {
      const caps = await this.fs.capabilities(doc.path);
      if (!isStillCurrent()) return;

      if (!caps.read) {
        doc.capabilities = caps;
        doc.offline = true;
        doc.errorReason = markRaw(FsOfflineError.create({ path: doc.path }));
        doc.error = this.loadedDocuments.has(doc) ? undefined : "Target is offline";
        doc.loading = false;
        this.watcher.stop(doc.id);
        return;
      }

      doc.capabilities = caps;
      doc.offline = false;
    } catch (error) {
      if (!isStillCurrent()) return;
      const reason = extractErrorReason(error);
      doc.capabilities = OFFLINE_CAPABILITIES;
      this.watcher.stop(doc.id);
      if (reason instanceof FsOfflineError) {
        doc.offline = true;
        doc.errorReason = reason;
        doc.error = this.loadedDocuments.has(doc)
          ? undefined
          : error instanceof Error
            ? error.message
            : String(error);
      } else {
        doc.offline = false;
        doc.errorReason = reason;
        doc.error = error instanceof Error ? error.message : String(error);
      }
      doc.loading = false;
      return;
    }

    if (doc.capabilities.watch) {
      this.watcher.ensure(doc);
    }
    await this.fetchIntoDocument(doc, "explicit", {
      preserveDirtyDraft: options?.preserveDirtyDraft,
    });
    if (isStillCurrent() && !doc.offline && doc.capabilities.watch) {
      this.watcher.ensure(doc);
    }
  }

  private async fetchIntoDocument(
    doc: OpenEditorDocument,
    source: "explicit" | "watch" = "explicit",
    options?: { readonly preserveDirtyDraft?: boolean },
  ): Promise<void> {
    const startKey = doc.key;
    const startPath = doc.path;
    const startExternalDeleted = doc.externalDeleted;
    const preserveDirtyDraft = options?.preserveDirtyDraft === true && doc.content !== doc.savedContent;

    const canWatch = () =>
      !this.disposed &&
      this.watchOwner?.active !== false &&
      this.openDocuments.get(startKey) === doc &&
      doc.externalDeleted === startExternalDeleted;

    if (source === "watch") {
      while (canWatch()) {
        const pending = this.pendingWrite(startPath) ?? this.documentReads.get(doc)?.explicitDone;
        if (!pending) break;
        await pending.catch(() => undefined);
      }
      if (!canWatch()) return;
    }

    const { savedContent, mtimeMs, size, version } = doc;
    const epoch = this.nextReadEpoch(doc);
    const explicit = source === "explicit" ? Promise.withResolvers<void>() : undefined;
    const read = { epoch, explicitDone: explicit?.promise };
    this.documentReads.set(doc, read);

    const canApply = (
      decoded?: {
        readonly content: string;
        readonly mtimeMs: number;
        readonly size: number;
        readonly version?: string;
        readonly binary: boolean;
        readonly tooLarge: boolean;
      },
    ): boolean => {
      if (
        this.disposed ||
        this.readEpochs.get(doc) !== epoch ||
        this.documentReads.get(doc) !== read ||
        this.openDocuments.get(startKey) !== doc
      ) {
        return false;
      }
      if (source === "explicit") return true;
      if (
        !canWatch() ||
        !!this.pendingWrite(startPath) ||
        doc.savedContent !== savedContent ||
        doc.mtimeMs !== mtimeMs ||
        doc.version !== version ||
        doc.size !== size
      ) {
        return false;
      }
      if (!decoded) return true;
      const versionMatches =
        decoded.version !== undefined && version !== undefined && decoded.version === version;
      const unchanged =
        versionMatches ||
        (decoded.version === version &&
          decoded.mtimeMs === mtimeMs &&
          decoded.size === size &&
          decoded.binary === doc.binary &&
          decoded.tooLarge === doc.tooLarge &&
          decoded.content === savedContent);
      if (doc.content === savedContent) {
        return !unchanged || startExternalDeleted || doc.error !== undefined || doc.offline;
      }
      if (!unchanged) doc.externalChanged = true;
      return false;
    };

    if (source === "explicit") {
      doc.loading = true;
      if (!preserveDirtyDraft) {
        doc.error = undefined;
        doc.errorReason = undefined;
      }
    }

    try {
      const result = await this.fs.read(startPath, { maxBytes: MAX_EDITABLE_BYTES });
      const decoded = result.tooLarge
        ? { binary: false, tooLarge: true, content: "" }
        : { ...decodeContent(result.bytes), tooLarge: false };
      const payload = {
        content: decoded.content,
        mtimeMs: result.mtimeMs,
        size: result.size,
        version: result.version,
        binary: decoded.binary,
        tooLarge: decoded.tooLarge,
      };
      if (!canApply(payload)) return;

      if (preserveDirtyDraft && doc.content !== doc.savedContent) {
        const versionMatches =
          result.version !== undefined && doc.version !== undefined
            ? result.version === doc.version
            : !decoded.binary && !decoded.tooLarge && decoded.content === doc.savedContent;
        doc.offline = false;
        doc.error = undefined;
        doc.errorReason = undefined;
        doc.externalDeleted = false;
        if (versionMatches) {
          doc.mtimeMs = result.mtimeMs;
          doc.size = result.size;
          doc.version = result.version;
          doc.externalChanged = false;
        } else {
          doc.externalChanged = true;
        }
        this.loadedDocuments.add(doc);
        return;
      }

      doc.content = payload.content;
      this.languages.refreshDocument(doc);
      doc.savedContent = payload.content;
      doc.mtimeMs = payload.mtimeMs;
      doc.version = payload.version;
      doc.size = payload.size;
      doc.binary = payload.binary;
      doc.tooLarge = payload.tooLarge;
      doc.offline = false;
      doc.error = undefined;
      doc.errorReason = undefined;
      doc.externalDeleted = false;
      doc.externalChanged = false;
      this.loadedDocuments.add(doc);
      if (source === "explicit") {
        void this.drafts.delete(doc.key);
      }
    } catch (error) {
      if (!canApply()) return;
      const reason = extractErrorReason(error);
      if (reason instanceof FsOfflineError) {
        doc.offline = true;
        doc.capabilities = OFFLINE_CAPABILITIES;
        doc.errorReason = reason;
        doc.error =
          preserveDirtyDraft || this.loadedDocuments.has(doc)
            ? undefined
            : error instanceof Error
              ? error.message
              : String(error);
        this.watcher.stop(doc.id);
      } else if (reason instanceof FsNotFoundError && preserveDirtyDraft) {
        doc.offline = false;
        doc.externalDeleted = true;
        doc.error = undefined;
        doc.errorReason = reason;
      } else {
        doc.offline = false;
        doc.errorReason = reason;
        doc.error = error instanceof Error ? error.message : String(error);
      }
    } finally {
      if (this.documentReads.get(doc) === read) {
        this.documentReads.delete(doc);
        if (source === "explicit") doc.loading = false;
      }
      explicit?.resolve();
    }
  }

  private handleWatchEvent(doc: OpenEditorDocument, event: FsWatchEvent): void {
    if (event.type === "unlink") {
      this.nextReadEpoch(doc);
      this.documentReads.delete(doc);
      doc.externalDeleted = true;
      doc.loading = false;
      return;
    }

    if (event.type === "add") {
      const wasDeleted = doc.externalDeleted;
      doc.externalDeleted = false;
      if (wasDeleted && doc.content !== doc.savedContent) {
        doc.externalChanged = true;
      } else {
        void this.fetchIntoDocument(doc, "watch");
      }
      return;
    }

    if (event.type === "change") {
      void this.fetchIntoDocument(doc, "watch");
      return;
    }

    if (event.type === "reset" || event.type === "overflow") {
      if (doc.offline) {
        void this.syncCapabilitiesAndFetch(doc, { preserveDirtyDraft: this.isDirty(doc.path) });
      } else {
        void this.fetchIntoDocument(doc, "watch");
      }
    }
  }

  onDidEditContent(listener: ModelEditListener): () => void {
    this.modelEditListeners.add(listener);
    return () => this.modelEditListeners.delete(listener);
  }

  updateContent(
    path: FsPath,
    content: string,
    event?: editor.IModelContentChangedEvent,
  ): void {
    const doc = this.openDocuments.get(path.key);
    if (!doc) return;
    const previousContent = doc.content;
    doc.content = content;
    if (this.previewPath.value === doc.key) {
      this.previewPath.value = null;
    }
    if (doc.content !== doc.savedContent) {
      this.drafts.scheduleSave(buildDraftRecord(doc));
    } else {
      void this.drafts.delete(doc.key);
    }
    if (event && previousContent !== content) {
      for (const listener of this.modelEditListeners) listener(doc, previousContent, event);
    }
  }

  registerFileOpener(opener: FileOpener): () => void {
    this.fileOpeners.add(opener);
    return () => {
      this.fileOpeners.delete(opener);
    };
  }

  /** @internal */
  async tryOpenFileWithOpener(
    tabs: UiTabsService,
    input: OpenFileEditorTabInput,
    options?: OpenTabOptions,
  ): Promise<TabInstance | undefined> {
    for (const opener of this.fileOpeners) {
      const tab = await opener(tabs, input, options);
      if (tab) return tab;
    }
    return undefined;
  }

  registerSaveParticipant(participant: EditorSaveParticipant): () => void {
    this.saveParticipants.add(participant);
    return () => {
      this.saveParticipants.delete(participant);
    };
  }

  pinDocument(path: FsPath): void {
    if (this.previewPath.value === path.key) {
      this.previewPath.value = null;
    }
  }

  async saveDocument(path: FsPath): Promise<void> {
    const doc = this.openDocuments.get(path.key);
    if (!doc || doc.binary || doc.tooLarge) return;
    if (doc.untitled && doc.path instanceof UntitledFsPath) {
      throw new FsError(
        FsInvalidPathError.create({ path: doc.path }),
        "Cannot save untitled document without a file path",
      );
    }
    if (doc.loading) throw new Error("The file is still loading");
    if (doc.offline) {
      throw new FsError(FsOfflineError.create({ path: doc.path }), "Target is offline");
    }
    if (!doc.capabilities.write) {
      throw new FsError(
        FsPermissionError.create({ path: doc.path, readonly: true }),
        "Document is read-only",
      );
    }
    if (!this.loadedDocuments.has(doc)) throw new Error("The file has not loaded");

    const startKey = doc.key;
    const startPath = doc.path;
    await this.writePaths([startPath], async () => {
      if (this.openDocuments.get(startKey) !== doc) {
        throw new Error("Working copy closed while preparing to save");
      }
      this.nextReadEpoch(doc);
      for (const participant of Array.from(this.saveParticipants)) {
        if (!this.saveParticipants.has(participant)) continue;
        try {
          await participant(doc);
        } catch (error) {
          console.error(error);
        }
        if (this.openDocuments.get(startKey) !== doc) {
          throw new Error("Working copy closed while preparing to save");
        }
      }

      const originalContent = doc.content;
      const eol =
        this.languageSettings.value?.[doc.language]?.eol ??
        this.filesEol.value ??
        "auto";
      const content =
        eol === "\n" || eol === "\r\n"
          ? originalContent.replace(/\r\n|\r|\n/g, eol)
          : originalContent;
      const bytes = encodeUtf8(content);
      const writeOptions: FsWriteOptions | undefined =
        doc.untitled || doc.externalDeleted
          ? { create: true, overwrite: false }
          : doc.version !== undefined
            ? { expectedVersion: doc.version }
            : undefined;

      try {
        const wasUntitled = Boolean(doc.untitled);
        const result = await this.fs.write(doc.path, bytes, writeOptions);
        if (doc.content === originalContent) doc.content = content;
        doc.savedContent = content;
        doc.mtimeMs = result.mtimeMs;
        doc.version = result.version;
        doc.size = result.size;
        doc.offline = false;
        doc.error = undefined;
        doc.errorReason = undefined;
        doc.externalDeleted = false;
        doc.externalChanged = false;
        doc.untitled = false;
        this.pinDocument(doc.path);
        if (wasUntitled) {
          this.watcher.ensure(doc);
        }
        if (doc.content === doc.savedContent) {
          void this.drafts.delete(doc.key);
        } else {
          this.drafts.scheduleSave(buildDraftRecord(doc));
        }
      } catch (error) {
        const reason = extractErrorReason(error);
        doc.errorReason = reason;
        if (reason instanceof FsConflictError) {
          doc.externalChanged = true;
        } else if (reason instanceof FsAlreadyExistsError) {
          doc.externalDeleted = false;
          doc.externalChanged = true;
        } else if (reason instanceof FsNotFoundError) {
          doc.externalDeleted = true;
        } else if (reason instanceof FsOfflineError) {
          doc.offline = true;
          doc.capabilities = OFFLINE_CAPABILITIES;
          this.watcher.stop(doc.id);
        }
        throw error;
      }
    });
  }

  async renamePath(from: FsPath, to: FsPath): Promise<void> {
    if (isSameExactLocation(from, to)) return;
    if (!from.equals(to) && (from.isWithin(to) || to.isWithin(from))) {
      throw new FsError(
        FsInvalidPathError.create({ path: from }),
        "The source and destination overlap",
      );
    }

    await this.writePaths([from, to], async () => {
      const moves: Array<{
        readonly doc: OpenEditorDocument;
        readonly oldKey: string;
        readonly nextPath: FsPath;
        readonly externalDeleted: boolean;
      }> = [];

      for (const doc of this.openDocuments.values()) {
        const nextPath = remapFsPath(doc.path, from, to);
        if (!nextPath) continue;
        moves.push({
          doc,
          oldKey: doc.key,
          nextPath,
          externalDeleted: !doc.path.equals(from) && doc.externalDeleted,
        });
      }

      const movedIds = new Set(moves.map((move) => move.doc.id));
      for (const doc of this.openDocuments.values()) {
        if (movedIds.has(doc.id)) continue;
        if (doc.path.isWithin(to)) {
          throw new FsError(
            FsAlreadyExistsError.create({ path: to }),
            "The destination is already open",
          );
        }
      }

      for (const { doc } of moves) {
        if (doc.loading) throw new Error("The file is still loading");
      }

      const source = this.openDocuments.get(from.key);
      const result = await this.fs.rename(
        from,
        to,
        source?.version !== undefined ? { expectedVersion: source.version } : undefined,
      );

      const actualTo = result.path ?? to;
      const migratedDraftOldKeys = new Set<string>();
      for (const { doc, oldKey, nextPath, externalDeleted } of moves) {
        if (this.openDocuments.get(oldKey) !== doc) continue;
        const resolvedNextPath = remapFsPath(doc.path, from, actualTo) ?? nextPath;
        const nextLocation = makeLocation(resolvedNextPath);
        this.nextReadEpoch(doc);
        this.documentReads.delete(doc);
        this.openDocuments.delete(oldKey);
        doc.location = nextLocation;
        this.openDocuments.set(nextLocation.key, doc);
        this.languages.refreshDocument(doc);
        doc.externalDeleted = externalDeleted;
        if (oldKey === from.key && result.version !== undefined) {
          doc.version = result.version;
        }
        if (this.previewPath.value === oldKey) {
          this.previewPath.value = nextLocation.key;
        }

        migratedDraftOldKeys.add(oldKey);
        if (this.isDirty(doc.path)) {
          await this.drafts.move(oldKey, buildDraftRecord(doc));
        } else {
          await this.drafts.rename(
            oldKey,
            nextLocation.key,
            ExtensibleVariants.serialize(nextLocation.path),
          );
        }

        this.watcher.stop(doc.id);
        this.watcher.ensure(doc);
      }

      await migrateUnopenedDraftsForRename(this.drafts, from, actualTo, migratedDraftOldKeys);
      migrateTabsForRename(this.tabs, from, actualTo);
    });
  }

  private pendingWrite(path: FsPath): Promise<void> | undefined {
    for (const op of this.writingOps) {
      if (op.paths.some((reserved) => pathsOverlap(path, reserved))) {
        return op.pending;
      }
    }
    return undefined;
  }

  private async writePaths(paths: readonly FsPath[], write: () => Promise<void>): Promise<void> {
    if (paths.some((path) => !!this.pendingWrite(path))) {
      throw new Error("A file operation is already in progress");
    }
    const pending = Promise.resolve().then(write);
    const op = { paths, pending };
    this.writingOps.add(op);
    try {
      await pending;
    } finally {
      this.writingOps.delete(op);
    }
  }

  async reloadDocument(
    path: FsPath,
    options?: { readonly preserveDirtyDraft?: boolean },
  ): Promise<void> {
    const doc = this.openDocuments.get(path.key);
    if (!doc || doc.untitled || this.pendingWrite(doc.path)) return;
    await this.syncCapabilitiesAndFetch(doc, {
      preserveDirtyDraft: options?.preserveDirtyDraft,
    });
  }

  closeDocument(path: FsPath): void {
    const key = path.key;
    const doc = this.openDocuments.get(key);
    if (doc) {
      this.watcher.stop(doc.id);
      this.openDocuments.delete(key);
      this.documentsById.delete(doc.id);
      this.documentModels.release(doc.id);
    }
    if (this.previewPath.value === key) {
      this.previewPath.value = null;
    }
  }
}
