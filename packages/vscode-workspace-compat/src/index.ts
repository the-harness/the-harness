import { inject, optionalInject } from "@harness/di";
import {
  FsPath,
  FsService,
  OsFsPath,
  type FsExecutorId,
} from "@harness/fs";
import { UiGatewayService } from "@harness/gateway/ui";
import type { HarnessId } from "@harness/harness-identity/types";
import {
  UntitledFsPath,
  UiEditorService,
  type EditorDocument,
} from "@harness/ui-editor";
import { UiWorkspaceManagerService } from "@harness/ui-workspace";
import {
  EventEmitter,
  FileSystemError,
  Position,
  Range,
  TextDocumentChangeReason,
  TextDocumentData,
  Uri,
  type TextDocumentSnapshot,
  type TextEdit,
} from "@harness/vscode-types";
import * as monaco from "monaco-editor";
import { computed, onScopeDispose, watch, type ComputedRef } from "vue";

export {
  Disposable,
  EventEmitter,
  Position,
  Range,
  Selection,
  Uri,
  type Event,
} from "@harness/vscode-types";
export type { TextDocumentSnapshot } from "@harness/vscode-types";

export interface WorkspaceFolder {
  readonly uri: Uri;
  readonly name: string;
  readonly index: number;
}

export interface WorkspaceFoldersChangeEvent {
  readonly added: readonly WorkspaceFolder[];
  readonly removed: readonly WorkspaceFolder[];
}

export interface TextDocumentChangeEvent {
  readonly document: VscodeTextDocument;
  readonly reason?: TextDocumentChangeReason;
  readonly contentChanges: readonly {
    readonly range: Range;
    readonly rangeOffset: number;
    readonly rangeLength: number;
    readonly text: string;
  }[];
}

function isWin32Path(path: OsFsPath): boolean {
  return !path.path.startsWith("/");
}

export function osFsPathToUri(path: OsFsPath, defaultHarnessId?: string): Uri {
  const win32 = isWin32Path(path);
  if (
    path.executorId === undefined &&
    (defaultHarnessId === undefined || path.harnessId === defaultHarnessId)
  ) {
    if (win32) {
      const slashed = path.path.replaceAll("\\", "/");
      if (slashed.startsWith("//")) {
        const rest = slashed.slice(2);
        const slash = rest.indexOf("/");
        return Uri.from({
          scheme: "file",
          authority: slash >= 0 ? rest.slice(0, slash) : rest,
          path: slash >= 0 ? rest.slice(slash) : "/",
        });
      }
      return Uri.from({
        scheme: "file",
        path: slashed.startsWith("/") ? slashed : `/${slashed}`,
      });
    }
    return Uri.file(path.path);
  }
  const authority = encodeURIComponent(
    path.executorId !== undefined ? `${path.harnessId}@${path.executorId}` : path.harnessId,
  );
  const slashed = win32 ? path.path.replaceAll("\\", "/") : path.path;
  const uriPath = slashed.startsWith("/") ? slashed : `/${slashed}`;
  const params = new URLSearchParams({
    harness: path.harnessId,
  });
  if (path.executorId !== undefined) params.set("executor", path.executorId);
  return Uri.from({
    scheme: "harness-fs",
    authority,
    path: uriPath,
    query: params.toString(),
  });
}

function safeDecodeURIComponent(value: string): string | undefined {
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
}

function stringToFileUri(rawPath: string): Uri {
  // Handle Windows drive (C:\... or C:/...) and UNC (\\server\share\...) directly so
  // browser-side Uri.file() (which assumes POSIX) does not mangle backslashes.
  if (/^[A-Za-z]:[\\/]/.test(rawPath)) {
    const slashed = rawPath.replaceAll("\\", "/");
    return Uri.from({
      scheme: "file",
      path: slashed.startsWith("/") ? slashed : `/${slashed}`,
    });
  }
  if (rawPath.startsWith("\\\\") && !rawPath.startsWith("\\\\\\")) {
    const slashed = rawPath.slice(2).replaceAll("\\", "/");
    const slash = slashed.indexOf("/");
    return Uri.from({
      scheme: "file",
      authority: slash >= 0 ? slashed.slice(0, slash) : slashed,
      path: slash >= 0 ? slashed.slice(slash) : "/",
    });
  }
  return Uri.file(rawPath);
}

function fileUriToNativePath(uri: Uri): string | undefined {
  if (uri.scheme !== "file") return undefined;
  const rawPath = uri.path;
  if (uri.authority) {
    const pathPart = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
    return `\\\\${uri.authority}${pathPart.replaceAll("/", "\\")}`;
  }
  if (/^\/[A-Za-z]:(?:\/|$)/.test(rawPath)) {
    const drive = rawPath.slice(1).replaceAll("/", "\\");
    return drive.length === 2 ? `${drive}\\` : drive;
  }
  if (/^\/[A-Za-z]:\\/.test(rawPath)) {
    return rawPath.slice(1);
  }
  if (/^\/\\\\[^\\]+\\[^\\]+/.test(rawPath)) {
    return rawPath.slice(1);
  }
  return rawPath || undefined;
}

export function fsPathToUri(path: FsPath, defaultHarnessId?: string): Uri {
  if (path instanceof OsFsPath) return osFsPathToUri(path, defaultHarnessId);
  return Uri.from({
    scheme: "harness-fs",
    authority: encodeURIComponent(path.harnessId ?? "virtual"),
    path: `/${encodeURIComponent(path.key)}`,
  });
}

export function uriToOsFsPath(
  uri: Uri,
  roots: readonly OsFsPath[],
  defaultHarnessId?: string,
): OsFsPath | undefined {
  if (uri.scheme === "harness-fs") {
    const decodedAuth = safeDecodeURIComponent(uri.authority);
    if (decodedAuth === undefined) return undefined;
    const params = new URLSearchParams(uri.query);
    const atIndex = decodedAuth.indexOf("@");
    const authHarness = atIndex >= 0 ? decodedAuth.slice(0, atIndex) : decodedAuth;
    const authExecutor =
      atIndex >= 0 && atIndex < decodedAuth.length - 1 ? decodedAuth.slice(atIndex + 1) : undefined;
    const harnessId = (params.get("harness") ?? authHarness) as HarnessId;
    const executorParam = params.get("executor");
    const executorId = (executorParam ?? authExecutor) as FsExecutorId | undefined;
    if (!harnessId) return undefined;
    let nativePath = uri.path;
    if (/^\/[A-Za-z]:(?:\/|$)/.test(nativePath)) {
      nativePath = nativePath.slice(1).replaceAll("/", "\\");
      if (nativePath.length === 2) nativePath = `${nativePath}\\`;
    } else if (/^\/\/[^/]+\/[^/]+/.test(nativePath)) {
      nativePath = nativePath.replaceAll("/", "\\");
    }
    try {
      return OsFsPath.create({
        harnessId,
        ...(executorId !== undefined ? { executorId } : {}),
        path: nativePath,
      });
    } catch {
      return undefined;
    }
  }
  if (uri.scheme !== "file") return undefined;
  const nativePath = fileUriToNativePath(uri);
  if (!nativePath) return undefined;
  const sorted = [...roots].sort((a, b) => b.path.length - a.path.length);
  for (const root of sorted) {
    if (osFsPathToUri(root, defaultHarnessId).scheme !== "file") {
      continue;
    }
    let candidate: OsFsPath;
    try {
      candidate = OsFsPath.create({ harnessId: root.harnessId, path: nativePath });
    } catch {
      return undefined;
    }
    const rel = candidate.relativeTo(root);
    if (rel !== undefined) {
      return rel ? root.join(rel) : root;
    }
  }
  return undefined;
}

function snapshotOf(
  doc: EditorDocument,
  version: number,
  uri: Uri,
  closed = false,
): TextDocumentSnapshot {
  return {
    uri: uri.toJSON(),
    text: doc.content,
    version,
    languageId: doc.language,
    isDirty: doc.content !== doc.savedContent,
    eol: doc.content.includes("\r\n") ? 2 : 1,
    encoding: "utf8",
    isUntitled: Boolean(doc.untitled),
    isClosed: closed,
  };
}

function editedContent(
  document: TextDocumentData,
  edits: readonly Pick<TextEdit, "range" | "newText" | "newEol">[],
): string | undefined {
  const offsets = edits
    .map((edit, index) => ({
      start: document.offsetAt(edit.range.start),
      end: document.offsetAt(edit.range.end),
      text: edit.newText,
      index,
    }))
    .sort((a, b) => a.start - b.start || a.end - b.end || a.index - b.index);
  for (let i = 1; i < offsets.length; i++) {
    if (offsets[i]!.start < offsets[i - 1]!.end) return undefined;
  }
  let content = document.getText();
  for (const edit of offsets.reverse())
    content = content.slice(0, edit.start) + edit.text + content.slice(edit.end);
  const eol = edits.findLast((edit) => edit.newEol !== undefined)?.newEol;
  return eol === undefined ? content : content.replace(/\r\n|\r|\n/g, eol === 2 ? "\r\n" : "\n");
}

export class VscodeTextDocument extends TextDocumentData {
  private readonly doc: EditorDocument;
  private readonly formatUri: (path: FsPath) => Uri;
  private readonly snapshotPath: FsPath;
  private readonly snapshotKey: string;

  get fsPath(): FsPath {
    return this.snapshotPath;
  }

  get docKey(): string {
    return this.snapshotKey;
  }

  constructor(
    doc: EditorDocument,
    editorService: UiEditorService,
    formatUri: (path: FsPath) => Uri = (path) => fsPathToUri(path),
  ) {
    const path = doc.path;
    const key = doc.key;
    super(snapshotOf(doc, 1, formatUri(path)), async () => {
      if (
        doc.loading ||
        doc.offline ||
        !doc.capabilities.write ||
        doc.error ||
        doc.binary ||
        doc.tooLarge ||
        doc.key !== key ||
        editorService.getDocument(path) !== doc
      )
        return false;
      try {
        await editorService.saveDocument(path);
        return true;
      } catch {
        return false;
      }
    });
    this.doc = doc;
    this.formatUri = formatUri;
    this.snapshotPath = path;
    this.snapshotKey = key;
  }

  refresh(closed = false): void {
    const version = this.version + (this.getText() !== this.doc.content ? 1 : 0);
    this.update(snapshotOf(this.doc, version, this.formatUri(this.snapshotPath), closed));
  }
}

export class VscodeWorkspaceCompatService {
  private readonly workspace = inject(UiWorkspaceManagerService);
  private readonly editorService = inject(UiEditorService);
  private readonly fsService = optionalInject(FsService);
  private readonly gateway = optionalInject(UiGatewayService);
  private readonly documents = new Map<
    string,
    { source: EditorDocument; document: VscodeTextDocument }
  >();
  private readonly fileUris = new Map<
    monaco.editor.ITextModel,
    { uri: Uri; disposable: monaco.IDisposable }
  >();
  private readonly modelUriEmitter = new EventEmitter<{
    model: monaco.editor.ITextModel;
    previous: Uri;
  }>();
  private readonly foldersChangeEmitter = new EventEmitter<WorkspaceFoldersChangeEvent>();
  private readonly openDocEmitter = new EventEmitter<VscodeTextDocument>();
  private readonly changeDocEmitter = new EventEmitter<TextDocumentChangeEvent>();
  private readonly saveDocEmitter = new EventEmitter<VscodeTextDocument>();
  private readonly closeDocEmitter = new EventEmitter<VscodeTextDocument>();

  readonly onDidChangeWorkspaceFolders = this.foldersChangeEmitter.event;
  readonly onDidOpenTextDocument = this.openDocEmitter.event;
  readonly onDidChangeTextDocument = this.changeDocEmitter.event;
  readonly onDidSaveTextDocument = this.saveDocEmitter.event;
  readonly onDidCloseTextDocument = this.closeDocEmitter.event;

  readonly workspaceFolders: ComputedRef<readonly WorkspaceFolder[]> = computed(() => {
    const defaultHarnessId = this.gateway?.defaultHarnessId.value;
    return this.workspace.activeRoots.value.map((root, index) => ({
      uri: osFsPathToUri(root, defaultHarnessId),
      name: root.basename,
      index,
    }));
  });

  readonly textDocuments: ComputedRef<readonly VscodeTextDocument[]> = computed(() =>
    Array.from(this.editorService.documents.values())
      .filter((doc) => !doc.loading && !doc.error && !doc.binary && !doc.tooLarge)
      .map((doc) => this.wrapDocument(doc)),
  );

  constructor() {
    const stopRootsWatch = watch(
      () => this.workspaceFolders.value,
      (next, prev) => {
        const nextUris = new Set(next.map((folder) => folder.uri.toString()));
        const prevUris = new Set(prev.map((folder) => folder.uri.toString()));
        const added = next.filter((folder) => !prevUris.has(folder.uri.toString()));
        const removed = prev.filter((folder) => !nextUris.has(folder.uri.toString()));
        if (added.length || removed.length) this.foldersChangeEmitter.fire({ added, removed });
      },
    );
    const known = new Map<
      string,
      { text: string; language: string; mtimeMs: number; saved: string; document: VscodeTextDocument }
    >();
    const stopDocsWatch = watch(
      () =>
        Array.from(this.editorService.documents.values()).map((doc) => ({
          doc,
          content: doc.content,
          language: doc.language,
          saved: doc.savedContent,
          mtimeMs: doc.mtimeMs,
          loading: doc.loading,
          error: doc.error,
          binary: doc.binary,
          tooLarge: doc.tooLarge,
        })),
      (items) => {
        const keys = new Set(items.map(({ doc }) => doc.key));
        for (const item of items) {
          if (item.loading || item.error || item.binary || item.tooLarge) continue;
          const previous = known.get(item.doc.key);
          const document = this.wrapDocument(item.doc);
          if (!previous) {
            known.set(item.doc.key, {
              text: item.content,
              language: item.language,
              mtimeMs: item.mtimeMs,
              saved: item.saved,
              document,
            });
            this.openDocEmitter.fire(document);
            continue;
          }
          if (previous.language !== item.language) this.openDocEmitter.fire(document);
          if (previous.text !== item.content) {
            const old = new TextDocumentData({ ...document.toJSON(), text: previous.text });
            this.changeDocEmitter.fire({
              document,
              contentChanges: [
                {
                  range: new Range(new Position(0, 0), old.positionAt(previous.text.length)),
                  rangeOffset: 0,
                  rangeLength: previous.text.length,
                  text: item.content,
                },
              ],
            });
          } else if ((previous.text !== previous.saved) !== (item.content !== item.saved)) {
            this.changeDocEmitter.fire({ document, contentChanges: [] });
          }
          if (
            (previous.saved !== item.saved || previous.mtimeMs !== item.mtimeMs) &&
            item.content === item.saved
          ) {
            this.saveDocEmitter.fire(document);
          }
          known.set(item.doc.key, {
            text: item.content,
            language: item.language,
            mtimeMs: item.mtimeMs,
            saved: item.saved,
            document,
          });
        }
        for (const [key, previous] of known) {
          if (keys.has(key)) continue;
          previous.document.refresh(true);
          this.closeDocEmitter.fire(previous.document);
          known.delete(key);
          this.documents.delete(key);
        }
      },
      { immediate: true },
    );
    const stopModelEdits = this.editorService.onDidEditContent((source, previousContent, event) => {
      const previous = known.get(source.key);
      if (!previous || previous.text !== previousContent) return;
      const document = this.wrapDocument(source);
      if (document !== previous.document) return;
      previous.text = source.content;
      this.changeDocEmitter.fire({
        document,
        contentChanges: event.changes.map(({ range, rangeOffset, rangeLength, text }) => ({
          range: new Range(
            range.startLineNumber - 1,
            range.startColumn - 1,
            range.endLineNumber - 1,
            range.endColumn - 1,
          ),
          rangeOffset,
          rangeLength,
          text,
        })),
        reason: event.isUndoing
          ? TextDocumentChangeReason.Undo
          : event.isRedoing
            ? TextDocumentChangeReason.Redo
            : undefined,
      });
    });
    onScopeDispose(() => {
      stopRootsWatch();
      stopDocsWatch();
      stopModelEdits();
      known.clear();
      this.documents.clear();
      for (const entry of this.fileUris.values()) entry.disposable.dispose();
      this.fileUris.clear();
      this.modelUriEmitter.dispose();
      this.foldersChangeEmitter.dispose();
      this.openDocEmitter.dispose();
      this.changeDocEmitter.dispose();
      this.saveDocEmitter.dispose();
      this.closeDocEmitter.dispose();
    });
  }

  toUri(path: FsPath): Uri {
    if (path instanceof UntitledFsPath) {
      return Uri.from({ scheme: "untitled", path: path.name });
    }
    const uri = fsPathToUri(path, this.gateway?.defaultHarnessId.value);
    return this.editorService.getDocument(path)?.untitled ? uri.with({ scheme: "untitled" }) : uri;
  }

  setModelDocumentUri(model: monaco.editor.ITextModel, resource: Uri | undefined): void {
    const previous = this.documentUri(model);
    if (resource) {
      const existing = this.fileUris.get(model);
      if (existing) existing.uri = resource;
      else {
        const disposable = model.onWillDispose(() => this.setModelDocumentUri(model, undefined));
        this.fileUris.set(model, { uri: resource, disposable });
      }
    } else {
      const existing = this.fileUris.get(model);
      if (existing) {
        existing.disposable.dispose();
        this.fileUris.delete(model);
      }
    }
    if (previous.toString() === this.documentUri(model).toString()) return;
    this.modelUriEmitter.fire({ model, previous });
  }

  onDidChangeModelDocumentUri(
    listener: (model: monaco.editor.ITextModel, previous: Uri) => void,
  ): monaco.IDisposable {
    return this.modelUriEmitter.event(({ model, previous }) => listener(model, previous));
  }

  documentUri(model: monaco.editor.ITextModel): Uri {
    return this.fileUris.get(model)?.uri ?? Uri.from(model.uri);
  }

  documentUriForModel(resource: monaco.Uri): Uri {
    const model = monaco.editor.getModel(resource);
    return model ? this.documentUri(model) : Uri.from(resource);
  }

  modelsForDocument(uri: Uri): monaco.editor.ITextModel[] {
    const key = uri.toString();
    const models = [...this.fileUris]
      .filter(([, entry]) => entry.uri.toString() === key)
      .map(([model]) => model);
    const own = monaco.editor.getModel(monaco.Uri.from(uri.toJSON()));
    return own && !this.fileUris.has(own) ? [own, ...models] : models;
  }

  resolveOsFsPath(uriOrPath: Uri | string): OsFsPath | undefined {
    if (typeof uriOrPath === "string") {
      if (
        !uriOrPath.startsWith("/") &&
        !/^[A-Za-z]:[\\/]/.test(uriOrPath) &&
        !(uriOrPath.startsWith("\\\\") && !uriOrPath.startsWith("\\\\\\"))
      ) {
        return undefined;
      }
    }
    const uri = typeof uriOrPath === "string" ? stringToFileUri(uriOrPath) : uriOrPath;
    const osPath = uriToOsFsPath(
      uri,
      this.workspace.activeRoots.value,
      this.gateway?.defaultHarnessId.value,
    );
    if (!osPath) return undefined;
    return this.workspace.activeRoots.value.some((root) => osPath.isWithin(root))
      ? osPath
      : undefined;
  }

  private resolveRootForUri(uri: Uri): { readonly root: OsFsPath; readonly path: OsFsPath; readonly relativePath: string } | undefined {
    const path = this.resolveOsFsPath(uri);
    if (!path) return undefined;
    const root = [...this.workspace.activeRoots.value]
      .sort((a, b) => b.path.length - a.path.length)
      .find((candidate) => path.isWithin(candidate));
    if (!root) return undefined;
    const relativePath = path.relativeTo(root);
    if (relativePath === undefined) return undefined;
    return { root, path, relativePath };
  }

  private wrapDocument(source: EditorDocument): VscodeTextDocument {
    let entry = this.documents.get(source.key);
    if (!entry || entry.source !== source || entry.document.docKey !== source.key) {
      entry = {
        source,
        document: new VscodeTextDocument(source, this.editorService, (path) => this.toUri(path)),
      };
      this.documents.set(source.key, entry);
    }
    entry.document.refresh();
    return entry.document;
  }

  getTextDocument(path: FsPath): VscodeTextDocument | undefined {
    const doc = this.editorService.getDocument(path);
    return doc ? this.wrapDocument(doc) : undefined;
  }

  registerSaveParticipant(
    participant: (document: VscodeTextDocument) => void | Promise<void>,
  ): () => void {
    return this.editorService.registerSaveParticipant((doc) => participant(this.wrapDocument(doc)));
  }

  applySaveEdits(document: VscodeTextDocument, version: number, edits: readonly TextEdit[]): void {
    if (this.getTextDocument(document.fsPath) !== document || document.version !== version) return;
    const content = editedContent(document, edits);
    if (content !== undefined && content !== document.getText())
      this.editorService.updateContent(document.fsPath, content);
  }

  private findWorkspaceFolderMatch(
    uriOrPath: Uri | string,
  ):
    | {
        readonly folder: WorkspaceFolder;
        readonly root: OsFsPath;
        readonly relativePath: string;
      }
    | undefined {
    const osPath = this.resolveOsFsPath(uriOrPath);
    if (!osPath) return undefined;
    const roots = this.workspace.activeRoots.value;
    const folders = this.workspaceFolders.value;
    let best:
      | {
          readonly folder: WorkspaceFolder;
          readonly root: OsFsPath;
          readonly relativePath: string;
        }
      | undefined;
    for (let i = 0; i < roots.length; i++) {
      const root = roots[i]!;
      const folder = folders[i];
      if (!folder) continue;
      const relativePath = osPath.relativeTo(root);
      if (relativePath === undefined) continue;
      if (!best || root.path.length > best.root.path.length) {
        best = { folder, root, relativePath };
      }
    }
    return best;
  }

  getWorkspaceFolder(uri: Uri): WorkspaceFolder | undefined {
    return this.findWorkspaceFolderMatch(uri)?.folder;
  }

  asRelativePath(
    pathOrUri: string | Uri,
    includeWorkspaceFolder = this.workspaceFolders.value.length > 1,
  ): string {
    const match = this.findWorkspaceFolderMatch(pathOrUri);
    if (!match) return typeof pathOrUri === "string" ? pathOrUri : pathOrUri.fsPath;
    const { folder, relativePath } = match;
    return includeWorkspaceFolder
      ? `${folder.name}${relativePath ? `/${relativePath}` : ""}`
      : relativePath;
  }

  resolveDocumentLanguage(path: string, firstLine: string): string {
    return this.editorService.resolveLanguage(path, firstLine);
  }

  async acquireTextModelReference(
    uri: Uri,
    monacoApi: typeof monaco,
  ): Promise<{ model: monaco.editor.ITextModel; isReadonly: boolean; dispose(): void } | undefined> {
    const osPath = this.resolveOsFsPath(uri);
    if (!osPath) return undefined;
    return await this.editorService.acquireModelReference(osPath, monacoApi, monacoApi.Uri.from(uri));
  }

  async openTextDocument(
    uriOrPath: Uri | string,
    options?: { readonly language?: string; readonly content?: string },
  ): Promise<VscodeTextDocument> {
    if (typeof uriOrPath !== "string" && uriOrPath.scheme === "untitled") {
      const osPath = uriOrPath.path
        ? this.resolveOsFsPath(uriOrPath.with({ scheme: "file" }))
        : undefined;
      const targetPath =
        osPath ?? UntitledFsPath.create({ name: uriOrPath.path || "Untitled-1" });
      const doc = this.editorService.openUntitledDocument(targetPath, options);
      return this.wrapDocument(doc);
    }
    const label = typeof uriOrPath === "string" ? uriOrPath : uriOrPath.fsPath;
    const osPath = this.resolveOsFsPath(uriOrPath);
    if (!osPath)
      throw FileSystemError.NoPermissions(`Path is outside active workspace roots: ${label}`);
    const doc = await this.editorService.openDocument(osPath);
    if (doc.error) throw new Error(doc.error);
    if (doc.binary || doc.tooLarge) throw new Error(`Cannot open text document: ${label}`);
    return this.wrapDocument(doc);
  }

  private refreshPathParent(target: FsPath): void {
    if (!(target instanceof OsFsPath)) return;
    for (const root of this.workspace.activeRoots.value) {
      const rel = target.relativeTo(root);
      if (rel === undefined) continue;
      const parent = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
      this.workspace.getRoot(root).refreshDir?.(parent);
      return;
    }
  }

  async renamePath(from: FsPath, to: FsPath): Promise<void> {
    await this.editorService.renamePath(from, to);
    this.refreshPathParent(from);
    this.refreshPathParent(to);
  }

  setTextDocumentLanguage(uri: Uri, languageId: string): void {
    const osPath = this.resolveOsFsPath(uri);
    if (!osPath)
      throw FileSystemError.NoPermissions(`Path is outside active workspace roots: ${uri.fsPath}`);
    const source = this.editorService.getDocument(osPath);
    if (!source || source.loading || source.error || source.binary || source.tooLarge)
      throw FileSystemError.Unavailable(`Text document is not open: ${uri.toString()}`);
    this.editorService.setDocumentLanguage(source, languageId);
    this.wrapDocument(source);
  }

  async applyEdit(
    entries: readonly [Uri, readonly { range: Range; newText: string }[]][],
  ): Promise<boolean> {
    const pending: { document: VscodeTextDocument; version: number; content: string }[] = [];
    try {
      for (const [uri, edits] of entries) {
        const document = await this.openTextDocument(uri);
        const content = editedContent(document, edits);
        if (content === undefined) return false;
        pending.push({ document, version: document.version, content });
      }
    } catch {
      return false;
    }
    for (const item of pending) {
      const current = this.getTextDocument(item.document.fsPath);
      if (current?.version !== item.version) return false;
    }
    for (const item of pending)
      this.editorService.updateContent(item.document.fsPath, item.content);
    return true;
  }

  private requireFs(): FsService {
    if (!this.fsService) throw new Error("FsService is not available in this scope");
    return this.fsService;
  }

  readonly fs = {
    readFile: async (uri: Uri): Promise<Uint8Array> => {
      const target = this.resolveOsFsPath(uri);
      if (!target) throw new Error(`Path is outside workspace: ${uri.path}`);
      const res = await this.requireFs().read(target);
      return res.bytes;
    },
    writeFile: async (uri: Uri, content: Uint8Array): Promise<void> => {
      const target = this.resolveOsFsPath(uri);
      if (!target) throw new Error(`Path is outside workspace: ${uri.path}`);
      await this.requireFs().write(target, content, { create: true, overwrite: true });
      this.refreshPathParent(target);
    },
    readDirectory: async (uri: Uri): Promise<[string, number][]> => {
      const resolved = this.resolveRootForUri(uri);
      if (!resolved) throw new Error(`Path is outside workspace: ${uri.path}`);
      const res = await this.workspace.getRoot(resolved.root).loadDir(resolved.relativePath);
      return res.entries.map((entry) => [entry.name, entry.type === "directory" ? 2 : 1]);
    },
    createDirectory: async (uri: Uri): Promise<void> => {
      const resolved = this.resolveRootForUri(uri);
      if (!resolved) throw new Error(`Path is outside workspace: ${uri.path}`);
      if (!resolved.relativePath) return;
      await this.requireFs().mkdir(resolved.path);
      this.refreshPathParent(resolved.path);
    },
    delete: async (uri: Uri): Promise<void> => {
      const target = this.resolveOsFsPath(uri);
      if (!target) throw new Error(`Path is outside workspace: ${uri.path}`);
      await this.requireFs().delete(target, { recursive: true });
      this.refreshPathParent(target);
    },
    rename: async (source: Uri, target: Uri): Promise<void> => {
      const from = this.resolveRootForUri(source);
      if (!from) throw new Error(`Path is outside workspace: ${source.path}`);
      const to = this.resolveRootForUri(target);
      if (!to || !from.root.equals(to.root)) {
        throw new Error("Renaming across workspace roots is not supported");
      }
      await this.renamePath(from.path, to.path);
    },
  };
}
