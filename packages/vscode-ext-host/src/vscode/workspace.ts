import * as path from "node:path";
import picomatch from "picomatch";
import {
  ExcludeSettingOptions,
  type CancellationToken as SearchCancellationToken,
  type TextDocumentSnapshot,
} from "@harness/vscode-types";
import { findWorkspaceFiles, type FindFiles2Options } from "../node/file-search.ts";
import {
  findWorkspaceText,
  type FindTextInFilesOptions,
  type TextSearchQuery,
  type TextSearchResult,
} from "../node/text-search.ts";
import type { ExtHostBridge } from "./bridge.ts";
import {
  isWorkspaceFileScheme,
  parseWorkspaceUri,
  relativeUriPath,
  uriBasename,
} from "../workspace-uri.ts";
import {
  CancellationTokenSource,
  Disposable,
  EventEmitter,
  FileSystemError,
  Position,
  Range,
  Uri,
  type Event,
} from "./types.ts";
import { createFileSystemApi } from "./file-system.ts";
import { createFileOperations } from "./file-operations.ts";
import { createNotebookApi } from "./notebooks.ts";
import { createTunnelApi } from "./tunnels.ts";
import { createWorkspaceFeatures } from "./workspace-features.ts";
import { createTextDocumentSaveApi } from "./text-document-save.ts";
import { createConfigurationApi } from "./configuration.ts";
import { getTextDocuments, reviveTextDocument, virtualDocumentViewIds } from "./document.ts";

export type GlobPattern =
  | string
  | {
      baseUri?: {
        scheme: string;
        path?: string;
        authority?: string;
        query?: string;
        fragment?: string;
      };
      base?: string;
      pattern: string;
    };
type Folder = { uri: Uri; name: string; index: number };
type FileChange = { type: string; uri: Uri };
type ContentProvider = {
  onDidChange?: Event<Uri>;
  provideTextDocumentContent(
    uri: Uri,
    token: import("@harness/vscode-types").CancellationToken,
  ): string | undefined | null | PromiseLike<string | undefined | null>;
};
type ContentReader = ContentProvider["provideTextDocumentContent"];
type HostDocument = ReturnType<typeof reviveTextDocument>;
export interface FileSearchProvider {
  provideFileSearchResults(
    query: { pattern: string },
    options: {
      folder: Uri;
      includes: string[];
      excludes: string[];
      maxResults?: number;
      useIgnoreFiles?: boolean;
      useGlobalIgnoreFiles?: boolean;
      useParentIgnoreFiles?: boolean;
      followSymlinks?: boolean;
      session?: unknown;
    },
    token: SearchCancellationToken,
  ): Uri[] | undefined | null | PromiseLike<Uri[] | undefined | null>;
}
export interface TextSearchProvider {
  provideTextSearchResults(
    query: TextSearchQuery,
    options: {
      folder: Uri;
      includes: string[];
      excludes: string[];
      useIgnoreFiles?: boolean;
      useGlobalIgnoreFiles?: boolean;
      useParentIgnoreFiles?: boolean;
      followSymlinks?: boolean;
      maxResults?: number;
      previewOptions?: { matchLines: number; charsPerLine: number };
      beforeContext?: number;
      afterContext?: number;
      encoding?: string;
    },
    progress: { report(result: TextSearchResult): void },
    token: SearchCancellationToken,
  ):
    | { limitHit?: boolean }
    | undefined
    | null
    | PromiseLike<{ limitHit?: boolean } | undefined | null>;
}

function watcherRelativePath(base: Uri, uri: Uri, caseSensitive: boolean): string | undefined {
  return relativeUriPath(base, uri, caseSensitive);
}

function compileLocalWatcherExcludes(
  patterns: readonly string[],
  caseSensitive: boolean,
): (base: Uri, relativePath: string) => boolean {
  if (!patterns.length) return () => false;
  const relative: string[] = [];
  const absolute: string[] = [];
  for (const pattern of patterns) {
    const target = path.isAbsolute(pattern) || pattern.startsWith("**") ? absolute : relative;
    target.push(pattern.replaceAll(path.sep, "/"));
  }
  const options = { dot: true, nocase: !caseSensitive, nonegate: true, windows: false };
  const matchesRelative = picomatch(relative, options);
  const matchesAbsolute = picomatch(absolute, options);

  return (base: Uri, relativePath: string) => {
    const root = (
      base.scheme === "file" ? base.fsPath.replaceAll(path.sep, "/") : base.path
    ).replace(/\/+$/, "");
    let candidate = relativePath;
    for (;;) {
      const fullPath = candidate ? `${root}/${candidate}` : root || "/";
      if ((candidate && matchesRelative(candidate)) || matchesAbsolute(fullPath)) return true;
      if (!candidate) return false;
      candidate = candidate.slice(0, Math.max(candidate.lastIndexOf("/"), 0));
    }
  };
}

export function createWorkspaceNamespace(bridge: ExtHostBridge) {
  const openDocEmitter = new EventEmitter<ReturnType<typeof reviveTextDocument>>();
  const closeDocEmitter = new EventEmitter<ReturnType<typeof reviveTextDocument>>();
  const saveDocEmitter = new EventEmitter<ReturnType<typeof reviveTextDocument>>();
  const changeDocEmitter = new EventEmitter<unknown>();
  const changeFoldersEmitter = new EventEmitter<{ added: Folder[]; removed: Folder[] }>();
  const fileEmitter = new EventEmitter<FileChange>();
  const contentProviders = new Map<string, ContentReader>();
  const documentProviders = new WeakMap<HostDocument, ContentReader | undefined>();
  const documentOpens = new Map<
    string,
    { source: object | undefined; promise: Promise<HostDocument> }
  >();
  const refreshes = new WeakMap<HostDocument, number>();
  let untitledCounter = 0;
  const fileSystem = createFileSystemApi(bridge, (changes) => {
    for (const change of changes) {
      fileEmitter.fire({
        type: change.type === 1 ? "change" : change.type === 2 ? "add" : "unlink",
        uri: change.uri,
      });
      if (change.type === 1 && !isWorkspaceFileScheme(change.uri.scheme))
        void refreshVirtualDocument(change.uri).catch(console.error);
    }
  });
  const notebooks = createNotebookApi(bridge, fileSystem.fs);
  const { applyNotebookEdit, applyCellTextEdits, notifyCellLanguageChanged, ...notebookNamespace } =
    notebooks;
  const fileOperations = createFileOperations(bridge, fileSystem.fs, {
    applyNotebookEdit,
    applyCellTextEdits,
  });
  async function readVirtualDocument(uri: Uri, read?: ContentReader): Promise<string> {
    if (!read) return new TextDecoder().decode(await fileSystem.fs.readFile(uri));
    const cancellation = new CancellationTokenSource();
    try {
      const text = await read(uri, cancellation.token);
      if (typeof text !== "string")
        throw FileSystemError.Unavailable(`No document content for ${uri}`);
      return text;
    } finally {
      cancellation.dispose();
    }
  }
  function documentSource(scheme: string): object | undefined {
    return isWorkspaceFileScheme(scheme) || scheme === "untitled"
      ? undefined
      : (contentProviders.get(scheme) ?? fileSystem.providerRegistration(scheme));
  }
  async function loadTextDocument(
    uri: Uri,
    source: object | undefined,
    untitledOptions?: { language?: string; content?: string },
  ): Promise<HostDocument> {
    const checkSource = () => {
      if (source !== documentSource(uri.scheme))
        throw FileSystemError.Unavailable(`Document content provider changed for ${uri}`);
    };
    checkSource();
    const provider = contentProviders.get(uri.scheme);
    const documents = getTextDocuments(bridge);
    let snapshot: TextDocumentSnapshot;
    if (isWorkspaceFileScheme(uri.scheme) || uri.scheme === "untitled")
      snapshot = (await bridge.callMain(
        "workspace.openTextDocument",
        uri.toJSON(),
        untitledOptions,
      )) as TextDocumentSnapshot;
    else {
      const text = await readVirtualDocument(uri, provider);
      checkSource();
      const firstLine = text.split(/\r?\n/, 1)[0]!;
      const language = await bridge.callMain(
        "workspace.resolveDocumentLanguage",
        uri.path,
        firstLine,
      );
      checkSource();
      const opened = documents.get(uri.toString());
      if (opened) return opened;
      snapshot = {
        uri: uri.toJSON(),
        text,
        version: 1,
        languageId: typeof language === "string" ? language : "plaintext",
        isDirty: false,
        eol: text.includes("\r\n") ? 2 : 1,
      };
    }
    const existed = documents.has(Uri.from(snapshot.uri).toString());
    const document = reviveTextDocument(bridge, snapshot);
    if (!isWorkspaceFileScheme(uri.scheme)) documentProviders.set(document, provider);
    if (!existed) {
      openDocEmitter.fire(document);
      if (!isWorkspaceFileScheme(uri.scheme))
        void bridge.activateByEvent?.(`onLanguage:${document.languageId}`).catch(console.error);
    }
    return document;
  }
  function closeTextDocument(document: HostDocument): void {
    document.update({ ...document.toJSON(), isClosed: true });
    getTextDocuments(bridge).delete(document.uri.toString());
    closeDocEmitter.fire(document);
  }
  bridge.commandHandlers.set("__ws.closeVirtualTextDocument", (id, resource) => {
    const key = Uri.from(resource as TextDocumentSnapshot["uri"]).toString();
    const document = getTextDocuments(bridge).get(key);
    if (document && virtualDocumentViewIds.get(document) === id) closeTextDocument(document);
  });
  bridge.commandHandlers.set("__ws.openVirtualTextDocument", async (rawUri) => {
    const uri = Uri.from(rawUri as Parameters<typeof Uri.from>[0]);
    const document = await workspace.openTextDocument(uri);
    const viewId = virtualDocumentViewIds.get(document) ?? crypto.randomUUID();
    virtualDocumentViewIds.set(document, viewId);
    return { documentId: viewId, snapshot: document.toJSON() };
  });
  async function refreshVirtualDocument(uri: Uri): Promise<void> {
    const document = getTextDocuments(bridge).get(uri.toString());
    if (!document) return;
    const version = document.version;
    const refresh = (refreshes.get(document) ?? 0) + 1;
    refreshes.set(document, refresh);
    const isCurrent = () =>
      !document.isClosed && document.version === version && refreshes.get(document) === refresh;
    const provider = documentProviders.has(document)
      ? documentProviders.get(document)
      : contentProviders.get(uri.scheme);
    const text = await readVirtualDocument(uri, provider).catch((error: unknown) => {
      if (isCurrent()) throw error;
    });
    if (text === undefined || !isCurrent() || text === document.getText()) return;
    const oldText = document.getText();
    const range = new Range(new Position(0, 0), document.positionAt(oldText.length));
    document.update({
      ...document.toJSON(),
      text,
      version: version + 1,
      eol: text.includes("\r\n") ? 2 : 1,
    });
    changeDocEmitter.fire({
      document,
      contentChanges: [{ range, rangeOffset: 0, rangeLength: oldText.length, text }],
    });
    const viewId = virtualDocumentViewIds.get(document);
    if (viewId && !document.isClosed)
      void bridge
        .callMain("window.updateVirtualTextDocument", viewId, document.toJSON())
        .catch(console.error);
  }
  const configuration = createConfigurationApi(bridge);
  const features = createWorkspaceFeatures(bridge);
  const tunnels = createTunnelApi(bridge);
  let folderSnapshot: Folder[] | undefined;
  const folders = (): Folder[] =>
    folderSnapshot ??
    bridge.getWorkspaceRoots().map((uri, index) => ({
      uri,
      name: uriBasename(uri),
      index,
    }));

  function containingFolder(uri: Uri, skipExact = false): Folder | undefined {
    let match: Folder | undefined;
    let matchLength = -1;
    for (const folder of folders()) {
      const relative = relativeUriPath(folder.uri, uri);
      if (relative === undefined || (skipExact && relative === "")) continue;
      const length = folder.uri.path.replace(/\/+$/, "").length;
      if (length > matchLength) {
        match = folder;
        matchLength = length;
      }
    }
    return match;
  }

  const decodeFolder = (folder: {
    uri: { scheme?: string; path: string; authority?: string; query?: string; fragment?: string };
    name: string;
    index: number;
  }): Folder => ({
    ...folder,
    uri: Uri.from({ ...folder.uri, scheme: folder.uri.scheme ?? "file" }),
  });

  bridge.commandHandlers.set("__ws.syncDocuments", (raw) => {
    const snapshots = raw as TextDocumentSnapshot[];
    const keys = new Set(snapshots.map((snapshot) => Uri.from(snapshot.uri).toString()));
    for (const [key, document] of getTextDocuments(bridge)) {
      if (keys.has(key) || documentProviders.has(document)) continue;
      document.update({ ...document.toJSON(), isClosed: true });
      getTextDocuments(bridge).delete(key);
    }
    for (const snapshot of snapshots) reviveTextDocument(bridge, snapshot);
  });
  bridge.commandHandlers.set("__ws.onDidOpenTextDocument", (raw) => {
    const snapshot = raw as TextDocumentSnapshot;
    const known = getTextDocuments(bridge).get(Uri.from(snapshot.uri).toString());
    const languageChanged =
      known && snapshot.version >= known.version && known.languageId !== snapshot.languageId;
    if (languageChanged) closeDocEmitter.fire(known);
    const document = reviveTextDocument(bridge, snapshot);
    if (!known || languageChanged) openDocEmitter.fire(document);
  });
  bridge.commandHandlers.set("__ws.onDidCloseTextDocument", (raw) => {
    const document = reviveTextDocument(bridge, raw as TextDocumentSnapshot);
    closeTextDocument(document);
  });
  bridge.commandHandlers.set("__ws.onDidSaveTextDocument", (raw) =>
    saveDocEmitter.fire(reviveTextDocument(bridge, raw as TextDocumentSnapshot)),
  );
  bridge.commandHandlers.set("__ws.onDidChangeTextDocument", (raw) => {
    const event = raw as {
      document: TextDocumentSnapshot;
      contentChanges: {
        range: { start: Position; end: Position };
        rangeOffset: number;
        rangeLength: number;
        text: string;
      }[];
      reason?: number;
    };
    changeDocEmitter.fire({
      ...event,
      document: reviveTextDocument(bridge, event.document),
      contentChanges: event.contentChanges.map((change) => ({
        ...change,
        range: new Range(
          new Position(change.range.start.line, change.range.start.character),
          new Position(change.range.end.line, change.range.end.character),
        ),
      })),
    });
  });
  bridge.commandHandlers.set("__ws.onDidChangeWorkspaceFolders", (raw) => {
    const event = raw as {
      added: Parameters<typeof decodeFolder>[0][];
      removed: Parameters<typeof decodeFolder>[0][];
      folders?: Parameters<typeof decodeFolder>[0][];
    };
    const added = event.added.map(decodeFolder);
    const removed = event.removed.map(decodeFolder);
    const removedUris = new Set(removed.map((folder) => folder.uri.toString()));
    const next = folders().filter((folder) => !removedUris.has(folder.uri.toString()));
    for (const folder of [...added].sort((a, b) => a.index - b.index))
      next.splice(folder.index, 0, folder);
    folderSnapshot = event.folders
      ? event.folders.map(decodeFolder)
      : next.map((folder, index) => ({ ...folder, index }));
    changeFoldersEmitter.fire({ added, removed });
  });
  bridge.commandHandlers.set("__ws.fileChanged", (raw) => {
    const event = raw as { type: string; uri: string };
    fileEmitter.fire({ type: event.type, uri: Uri.parse(event.uri) });
  });

  async function setTextDocumentLanguage(
    document: HostDocument,
    languageId: string,
  ): Promise<HostDocument> {
    const isOpen = () =>
      document &&
      !document.isClosed &&
      getTextDocuments(bridge).get(document.uri.toString()) === document;
    if (!isOpen()) throw new Error("Text document is not open");
    await bridge.callMain(
      "languages.setTextDocumentLanguage",
      document.uri.toJSON(),
      languageId,
      virtualDocumentViewIds.get(document),
    );
    if (!isOpen()) throw new Error("Text document closed while changing its language");
    if (document.languageId !== languageId) {
      closeDocEmitter.fire(document);
      document.update({ ...document.toJSON(), languageId });
      openDocEmitter.fire(document);
      notifyCellLanguageChanged(document);
      void bridge.activateByEvent?.(`onLanguage:${languageId}`).catch(console.error);
    }
    return document;
  }

  const watcherExclusionPatterns = (scope?: Uri) =>
    Object.entries(
      configuration.getConfiguration("files", scope)
        .get<Record<string, boolean>>("watcherExclude") ?? {},
    ).flatMap(([pattern, excluded]) => pattern && excluded === true ? [pattern] : []);
  const localWatcherExcludes = new Map<
    boolean,
    ReturnType<typeof compileLocalWatcherExcludes>
  >();
  configuration.onDidChangeConfiguration((event) => {
    if (event.affectsConfiguration("files.watcherExclude")) localWatcherExcludes.clear();
  });
  const getLocalWatcherExcludes = (caseSensitive: boolean) => {
    let compiled = localWatcherExcludes.get(caseSensitive);
    if (!compiled) {
      compiled = compileLocalWatcherExcludes(watcherExclusionPatterns(), caseSensitive);
      localWatcherExcludes.set(caseSensitive, compiled);
    }
    return compiled;
  };
  const fileSearchProviders = new Map<string, FileSearchProvider>();
  const textSearchProviders = new Map<string, TextSearchProvider>();
  const patternText = (pattern: GlobPattern) =>
    typeof pattern === "string" ? pattern : pattern.pattern;
  const searchPatternMatchesFolder = (pattern: GlobPattern, folder: Folder) => {
    if (typeof pattern === "string" || !pattern.baseUri) return true;
    const base = Uri.from(pattern.baseUri);
    return (
      base.scheme === folder.uri.scheme &&
      base.authority === folder.uri.authority &&
      (base.path === folder.uri.path || relativeUriPath(folder.uri, base, true) !== undefined)
    );
  };
  const createSearchToken = (token?: SearchCancellationToken) => {
    const source = new CancellationTokenSource();
    const signal = bridge.getRequestSignal?.();
    const onAbort = () => source.cancel();
    if (token?.isCancellationRequested || signal?.aborted) source.cancel();
    const subscription = token?.onCancellationRequested(() => source.cancel());
    signal?.addEventListener("abort", onAbort, { once: true });
    return {
      token: source.token,
      dispose() {
        subscription?.dispose();
        signal?.removeEventListener("abort", onAbort);
        source.dispose();
      },
    };
  };
  const fileSearchRoots = () =>
    folders()
      .filter(({ uri }) => uri.scheme === "file")
      .map(({ uri }) => uri.fsPath);
  const runFileSearchProviders = async (
    patterns: readonly GlobPattern[],
    options: {
      exclude?: GlobPattern[];
      maxResults?: number;
      useIgnoreFiles?: { local?: boolean; parent?: boolean; global?: boolean };
      followSymlinks?: boolean;
    },
    token?: SearchCancellationToken,
    results: Uri[] = [],
  ): Promise<Uri[]> => {
    const customFolders = folders().filter(
      ({ uri }) => uri.scheme !== "file" && fileSearchProviders.has(uri.scheme),
    );
    if (!customFolders.length) return results;
    const limit = options.maxResults;
    const search = createSearchToken(token);
    try {
      for (const folder of customFolders) {
        if (search.token.isCancellationRequested) break;
        if (limit !== undefined && results.length >= limit) break;
        const provider = fileSearchProviders.get(folder.uri.scheme);
        if (!provider) continue;
        const includes = patterns
          .filter((pattern) => searchPatternMatchesFolder(pattern, folder))
          .map(patternText);
        if (!includes.length) continue;
        const excludes = (options.exclude ?? [])
          .filter((pattern) => searchPatternMatchesFolder(pattern, folder))
          .map(patternText);
        const remaining = limit === undefined ? undefined : limit - results.length;
        const found = await provider.provideFileSearchResults(
          { pattern: "" },
          {
            folder: folder.uri,
            includes,
            excludes,
            maxResults: remaining,
            useIgnoreFiles: options.useIgnoreFiles?.local,
            useGlobalIgnoreFiles: options.useIgnoreFiles?.global,
            useParentIgnoreFiles: options.useIgnoreFiles?.parent,
            followSymlinks: options.followSymlinks,
          },
          search.token,
        );
        if (!found?.length) continue;
        for (const uri of found) {
          results.push(uri);
          if (limit !== undefined && results.length >= limit) break;
        }
      }
      return results;
    } finally {
      search.dispose();
    }
  };
  const runTextSearchProviders = async (
    query: TextSearchQuery,
    options: FindTextInFilesOptions,
    callback: (result: TextSearchResult) => void,
    token?: SearchCancellationToken,
    initialLimitHit = false,
    initialCount = 0,
  ): Promise<{ limitHit: boolean }> => {
    const customFolders = folders().filter(
      ({ uri }) => uri.scheme !== "file" && textSearchProviders.has(uri.scheme),
    );
    if (!customFolders.length || initialLimitHit) return { limitHit: initialLimitHit };
    const limit = options.maxResults;
    let count = initialCount;
    let limitHit = initialLimitHit || (limit !== undefined && count >= limit);
    const search = createSearchToken(token);
    try {
      for (const folder of customFolders) {
        if (search.token.isCancellationRequested || limitHit) break;
        const provider = textSearchProviders.get(folder.uri.scheme);
        if (!provider) continue;
        const includes =
          options.include !== undefined
            ? searchPatternMatchesFolder(options.include, folder)
              ? [patternText(options.include)]
              : []
            : [];
        if (options.include !== undefined && !includes.length) continue;
        const excludes =
          options.exclude !== undefined && searchPatternMatchesFolder(options.exclude, folder)
            ? [patternText(options.exclude)]
            : [];
        const complete = await provider.provideTextSearchResults(
          query,
          {
            folder: folder.uri,
            includes,
            excludes,
            useIgnoreFiles: options.useIgnoreFiles,
            useGlobalIgnoreFiles: options.useGlobalIgnoreFiles,
            useParentIgnoreFiles: options.useParentIgnoreFiles,
            followSymlinks: options.followSymlinks,
            maxResults: limit === undefined ? undefined : Math.max(limit - count, 0),
            previewOptions: options.previewOptions,
            beforeContext: options.beforeContext,
            afterContext: options.afterContext,
            encoding: options.encoding,
          },
          {
            report(result) {
              if (search.token.isCancellationRequested || limitHit) return;
              count++;
              callback(result);
              if (limit !== undefined && count >= limit) limitHit = true;
            },
          },
          search.token,
        );
        if (complete?.limitHit) limitHit = true;
      }
      return { limitHit };
    } finally {
      search.dispose();
    }
  };
  const workspace = {
    ...configuration,
    ...features,
    ...createTextDocumentSaveApi(bridge),
    ...tunnels,
    get tunnels() {
      return tunnels.tunnels;
    },
    ...fileOperations,
    ...notebookNamespace,
    get notebookDocuments() {
      return notebooks.notebookDocuments;
    },
    get isTrusted() {
      return features.isTrusted;
    },
    registerFileSystemProvider: fileSystem.registerFileSystemProvider,
    registerFileSearchProvider(scheme: string, provider: FileSearchProvider) {
      fileSearchProviders.set(scheme, provider);
      return new Disposable(() => {
        if (fileSearchProviders.get(scheme) === provider) fileSearchProviders.delete(scheme);
      });
    },
    registerTextSearchProvider(scheme: string, provider: TextSearchProvider) {
      textSearchProviders.set(scheme, provider);
      return new Disposable(() => {
        if (textSearchProviders.get(scheme) === provider) textSearchProviders.delete(scheme);
      });
    },
    registerTextDocumentContentProvider(scheme: string, provider: ContentProvider) {
      if (contentProviders.has(scheme))
        throw new Error(`Text document content provider already registered: ${scheme}`);
      const read: ContentReader = (uri, token) => provider.provideTextDocumentContent(uri, token);
      contentProviders.set(scheme, read);
      const subscription = provider.onDidChange?.((uri) => {
        const document = getTextDocuments(bridge).get(uri.toString());
        if (uri.scheme === scheme && document && documentProviders.get(document) === read)
          void refreshVirtualDocument(uri).catch(console.error);
      });
      return new Disposable(() => {
        contentProviders.delete(scheme);
        subscription?.dispose();
        for (const document of [...getTextDocuments(bridge).values()]) {
          if (document.uri.scheme !== scheme || documentProviders.get(document) !== read) continue;
          closeTextDocument(document);
          const viewId = virtualDocumentViewIds.get(document);
          if (viewId)
            void bridge.callMain("window.closeVirtualTextDocument", viewId).catch(console.error);
        }
      });
    },
    get workspaceFolders() {
      const current = folders();
      return current.length ? current : undefined;
    },
    get textDocuments() {
      return [...getTextDocuments(bridge).values()];
    },
    findFiles: async (
      include: GlobPattern,
      exclude?: GlobPattern | null,
      maxResults?: number,
      token?: SearchCancellationToken,
    ): Promise<Uri[]> => {
      const config = configuration.getConfiguration();
      const options = {
        exclude: exclude ? [exclude] : undefined,
        useExcludeSettings:
          exclude === null ? ExcludeSettingOptions.None : ExcludeSettingOptions.FilesExclude,
        useIgnoreFiles: {
          local:
            exclude === null || !config.get("search.experimental.useIgnoreFilesInFindFiles", false)
              ? false
              : undefined,
        },
        maxResults,
      };
      const local = await findWorkspaceFiles(
        fileSearchRoots(),
        [include],
        options,
        config,
        token,
        bridge.getRequestSignal?.(),
      );
      return runFileSearchProviders([include], options, token, local);
    },
    fs: fileSystem.fs,
    async findFiles2(
      patterns: readonly GlobPattern[],
      options?: FindFiles2Options,
      token?: SearchCancellationToken,
    ): Promise<Uri[]> {
      const resolved = { ...options, maxResults: options?.maxResults ?? 20_000 };
      const local = await findWorkspaceFiles(
        fileSearchRoots(),
        patterns,
        resolved,
        configuration.getConfiguration(),
        token,
        bridge.getRequestSignal?.(),
      );
      return runFileSearchProviders(patterns, resolved, token, local);
    },
    async findTextInFiles(
      query: TextSearchQuery,
      optionsOrCallback: FindTextInFilesOptions | ((result: TextSearchResult) => void),
      callbackOrToken?: ((result: TextSearchResult) => void) | SearchCancellationToken,
      token?: SearchCancellationToken,
    ): Promise<{ limitHit: boolean }> {
      const isCallback = typeof optionsOrCallback === "function";
      const options = isCallback ? {} : (optionsOrCallback ?? {});
      const callback = isCallback ? optionsOrCallback : callbackOrToken;
      const cancellation = isCallback ? (callbackOrToken as SearchCancellationToken) : token;
      if (typeof callback !== "function") throw new TypeError("Expected a text search callback");
      let localCount = 0;
      const local = await findWorkspaceText(
        fileSearchRoots(),
        query,
        options,
        configuration.getConfiguration(),
        (result) => {
          localCount++;
          callback(result);
        },
        cancellation,
        bridge.getRequestSignal?.(),
      );
      return runTextSearchProviders(
        query,
        options,
        callback,
        cancellation,
        local.limitHit,
        localCount,
      );
    },
    async save(uri: Uri): Promise<Uri | undefined> {
      const result = (await bridge.callMain("workspace.save", uri.toJSON())) as
        | Parameters<typeof Uri.from>[0]
        | undefined;
      return result ? Uri.from(result) : undefined;
    },
    async saveAll(includeUntitled?: boolean): Promise<boolean> {
      return Boolean(await bridge.callMain("workspace.saveAll", includeUntitled ?? false));
    },
    onDidOpenTextDocument: openDocEmitter.event,
    onDidCloseTextDocument: closeDocEmitter.event,
    onDidSaveTextDocument: saveDocEmitter.event,
    onDidChangeTextDocument: changeDocEmitter.event,
    onDidChangeWorkspaceFolders: changeFoldersEmitter.event,
    async openTextDocument(
      uriOrPath?: Uri | string | { language?: string; content?: string },
    ) {
      let uri: Uri;
      let untitledOptions: { language?: string; content?: string } | undefined;
      if (
        uriOrPath === undefined ||
        (typeof uriOrPath === "object" && !Uri.isUri(uriOrPath))
      ) {
        uri = Uri.from({ scheme: "untitled", path: `Untitled-${++untitledCounter}` });
        if (uriOrPath) {
          untitledOptions = {
            ...(uriOrPath.language !== undefined ? { language: uriOrPath.language } : {}),
            ...(uriOrPath.content !== undefined ? { content: uriOrPath.content } : {}),
          };
        }
      } else {
        uri = typeof uriOrPath === "string" ? parseWorkspaceUri(uriOrPath) : uriOrPath;
      }
      if (uri?.scheme && uri.scheme !== "untitled" && !getTextDocuments(bridge).has(uri.toString())) {
        if (isWorkspaceFileScheme(uri.scheme)) {
          void fileSystem.activateProvider(uri.scheme);
        } else if (!contentProviders.has(uri.scheme) && !fileSystem.hasProvider(uri.scheme)) {
          await fileSystem.activateProvider(uri.scheme);
        }
      }
      if (!uri?.scheme) throw new Error("Untitled text documents are not supported");
      const key = uri.toString();
      const known = getTextDocuments(bridge).get(key);
      if (known) return known;
      const source = documentSource(uri.scheme);
      const previous = documentOpens.get(key);
      if (previous && previous.source === source) return previous.promise;

      const pending = {
        source,
        promise: Promise.resolve().then(() => loadTextDocument(uri, source, untitledOptions)),
      };
      documentOpens.set(key, pending);
      try {
        return await pending.promise;
      } finally {
        if (documentOpens.get(key) === pending) documentOpens.delete(key);
      }
    },
    createFileSystemWatcher(
      globPattern: GlobPattern,
      ignoreCreateEvents = false,
      ignoreChangeEvents = false,
      ignoreDeleteEvents = false,
    ) {
      const create = new EventEmitter<Uri>();
      const change = new EventEmitter<Uri>();
      const deleted = new EventEmitter<Uri>();
      const relativePattern = typeof globPattern === "string" ? undefined : globPattern;
      const base = relativePattern?.baseUri
        ? Uri.from(relativePattern.baseUri)
        : relativePattern?.base
          ? parseWorkspaceUri(relativePattern.base)
          : undefined;
      const glob = typeof globPattern === "string" ? globPattern : globPattern.pattern;
      const match = picomatch(glob, { dot: true, windows: false });
      const matchIgnoringCase = picomatch(glob, { dot: true, nocase: true, windows: false });
      const recursive = glob.includes("**") || glob.includes("/");
      const ignoresAllEvents = ignoreCreateEvents && ignoreChangeEvents && ignoreDeleteEvents;
      const providerWatch =
        base && !isWorkspaceFileScheme(base.scheme) && !ignoresAllEvents
          ? fileSystem.watch(base, {
              recursive,
              excludes: recursive ? watcherExclusionPatterns(base) : [],
            })
          : undefined;
      const subscription = fileEmitter.event((event) => {
        const uri = event.uri;
        const caseSensitive = fileSystem.isPathCaseSensitive(uri);
        const matchesResource = (root: Uri) => {
          const relative = watcherRelativePath(root, uri, caseSensitive);
          if (relative === undefined) return false;
          const included =
            relative === ""
              ? glob === "*" || glob === "**"
              : (caseSensitive ? match : matchIgnoringCase)(relative);
          if (!included || !isWorkspaceFileScheme(uri.scheme) || (relativePattern && !recursive))
            return included;
          return !getLocalWatcherExcludes(caseSensitive)(root, relative);
        };
        const matches = relativePattern
          ? base && matchesResource(base)
          : folders().some((folder) => matchesResource(folder.uri));
        if (!matches) return;
        if (!ignoreCreateEvents && (event.type === "add" || event.type === "addDir"))
          create.fire(uri);
        else if (!ignoreChangeEvents && event.type === "change") change.fire(uri);
        else if (!ignoreDeleteEvents && (event.type === "unlink" || event.type === "unlinkDir"))
          deleted.fire(uri);
      });
      return {
        ignoreCreateEvents,
        ignoreChangeEvents,
        ignoreDeleteEvents,
        ignoresCreateEvents: ignoreCreateEvents,
        ignoresChangeEvents: ignoreChangeEvents,
        ignoresDeleteEvents: ignoreDeleteEvents,
        onDidCreate: create.event,
        onDidChange: change.event,
        onDidDelete: deleted.event,
        dispose() {
          subscription.dispose();
          providerWatch?.dispose();
          create.dispose();
          change.dispose();
          deleted.dispose();
        },
      };
    },
    asRelativePath(pathOrUri: string | Uri, includeWorkspaceFolder = folders().length > 1): string {
      // An exact workspace root is labelled relative to its containing root.
      const uri = typeof pathOrUri === "string" ? parseWorkspaceUri(pathOrUri) : pathOrUri;
      const folder = containingFolder(uri, true);
      if (!folder)
        return typeof pathOrUri === "string"
          ? pathOrUri
          : uri.scheme === "file"
            ? uri.fsPath
            : uri.path;
      const relative = relativeUriPath(folder.uri, uri) ?? "";
      return includeWorkspaceFolder && folder.name ? `${folder.name}/${relative}` : relative;
    },
    getWorkspaceFolder(uri: Uri) {
      return containingFolder(uri);
    },
  };

  return { workspace, setTextDocumentLanguage };
}

export type WorkspaceNamespace = ReturnType<typeof createWorkspaceNamespace>["workspace"];
