import { inject, onServiceInit, optionalInject } from "@harness/di";
import {
  FsError,
  FsInvalidPathError,
  FsOfflineError,
  FsPermissionError,
  FsService,
  FsUnsupportedError,
  OsFsPath,
  unwrapFsRpcOutcome,
  type FsWatchEvent,
} from "@harness/fs";
import { RpcClientService } from "@harness/rpc";
import { onScopeDispose } from "reactivity";
import { markRaw, reactive } from "vue";
import {
  WorkspaceBrowseRpcContract,
  type ReadDirResult,
  type SearchFilesResult,
  type WorkspaceWatchEvent,
} from "./rpc.ts";

export interface FileTreeState {
  expandedIds: string[];
  selectedIds: string[];
}

export type FileChangeListener = (event: WorkspaceWatchEvent, sourceRoot: OsFsPath) => void;

export { parseWorkspaceNodeId, workspaceNodeId } from "./node-id.ts";

const EXPLORER_WATCH_EXCLUDE: readonly string[] = [".git", "node_modules", ".DS_Store"];

function isNonRetryableWatchError(error: unknown): boolean {
  if (!(error instanceof FsError)) return false;
  const { reason } = error;
  return (
    reason instanceof FsUnsupportedError ||
    reason instanceof FsInvalidPathError ||
    reason instanceof FsPermissionError ||
    (reason instanceof FsOfflineError && reason.notFound === true)
  );
}

function markReadDirPathsRaw(result: ReadDirResult): ReadDirResult {
  return {
    truncated: result.truncated,
    entries: result.entries.map((entry) => ({
      ...entry,
      path: markRaw(entry.path),
    })),
  };
}

export class WorkspaceRootService {
  readonly root: OsFsPath;
  private readonly rpcClient = inject(RpcClientService).use(WorkspaceBrowseRpcContract);
  private readonly fs = optionalInject(FsService);

  private readonly dirCache = reactive(new Map<string, ReadDirResult>());
  private readonly dirErrors = reactive(new Map<string, string>());
  private readonly loadingDirs = reactive(new Set<string>());
  private readonly changeListeners = new Set<FileChangeListener>();
  private readonly pendingDirs = new Map<
    string,
    { promise: Promise<ReadDirResult>; dirty: boolean }
  >();
  private readonly watchAbort = new AbortController();

  private get rpc() {
    this.watchAbort.signal.throwIfAborted();
    return this.rpcClient;
  }

  constructor(root: OsFsPath) {
    this.root = markRaw(root);
    onServiceInit(() => this.startWatcher());
    onScopeDispose(() => {
      this.watchAbort.abort();
      this.changeListeners.clear();
      this.dirCache.clear();
      this.dirErrors.clear();
      this.loadingDirs.clear();
    });
  }

  private reloadTrackedDirs(): void {
    for (const relativePath of new Set([
      ...this.dirCache.keys(),
      ...this.dirErrors.keys(),
      ...this.pendingDirs.keys(),
    ])) {
      void this.loadDir(relativePath, true).catch(() => {});
    }
  }

  private startWatcher(): void {
    if (!this.fs) return;
    const fs = this.fs;
    void (async () => {
      while (!this.watchAbort.signal.aborted) {
        try {
          for await (const event of fs.watch(
            [{ path: this.root, recursive: true, exclude: EXPLORER_WATCH_EXCLUDE }],
            this.watchAbort.signal,
          )) {
            if (this.watchAbort.signal.aborted) break;
            this.handleFsWatchEvent(event);
          }
        } catch (error) {
          if (this.watchAbort.signal.aborted) break;
          if (isNonRetryableWatchError(error)) {
            break;
          }
        }
        if (this.watchAbort.signal.aborted) break;
        this.reloadTrackedDirs();
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer);
            this.watchAbort.signal.removeEventListener("abort", done);
            resolve();
          };
          const timer = setTimeout(done, 250);
          this.watchAbort.signal.addEventListener("abort", done, { once: true });
        });
      }
    })();
  }

  private handleFsWatchEvent(event: FsWatchEvent): void {
    if (!(event.path instanceof OsFsPath)) return;
    const rel = event.path.relativeTo(this.root);
    if (rel === undefined) {
      if ((event.type === "reset" || event.type === "overflow") && this.root.isWithin(event.path)) {
        this.handleWatchEvent({
          type: event.type,
          root: this.root,
          path: this.root,
          relativePath: "",
        });
      }
      return;
    }
    this.handleWatchEvent({
      type: event.type,
      root: this.root,
      path: markRaw(event.path),
      relativePath: rel,
    });
  }

  private handleWatchEvent(event: WorkspaceWatchEvent): void {
    if (
      event.type === "reset" ||
      event.type === "overflow" ||
      event.relativePath === ".gitignore" ||
      event.relativePath === ""
    ) {
      this.reloadTrackedDirs();
    } else if (event.type === "addDir" || event.type === "unlinkDir") {
      for (const relativePath of new Set([
        ...this.dirCache.keys(),
        ...this.dirErrors.keys(),
        ...this.pendingDirs.keys(),
      ])) {
        if (
          relativePath === event.relativePath ||
          relativePath.startsWith(`${event.relativePath}/`)
        ) {
          void this.loadDir(relativePath, true).catch(() => {});
        }
      }
    }

    if (event.relativePath) {
      const parts = event.relativePath.split("/").filter(Boolean);
      const parentRel = parts.slice(0, -1).join("/");
      if (
        this.dirCache.has(parentRel) ||
        this.dirErrors.has(parentRel) ||
        this.pendingDirs.has(parentRel)
      ) {
        void this.loadDir(parentRel, true).catch(() => {});
      }
    }

    for (const listener of this.changeListeners) {
      listener(event, this.root);
    }
  }

  onFileChange(listener: FileChangeListener): () => void {
    this.watchAbort.signal.throwIfAborted();
    this.changeListeners.add(listener);
    return () => {
      this.changeListeners.delete(listener);
    };
  }

  isLoadingDir(relativePath = ""): boolean {
    return this.loadingDirs.has(relativePath);
  }

  getDirResult(relativePath = ""): ReadDirResult | undefined {
    return this.dirCache.get(relativePath);
  }

  getDirError(relativePath = ""): string | undefined {
    return this.dirErrors.get(relativePath);
  }

  refreshDir(relativePath = ""): void {
    if (this.watchAbort.signal.aborted) return;
    void this.loadDir(relativePath, true).catch(() => {});
  }

  async loadDir(relativePath = "", force = false): Promise<ReadDirResult> {
    this.watchAbort.signal.throwIfAborted();
    const pending = this.pendingDirs.get(relativePath);
    if (pending) {
      if (force) pending.dirty = true;
      return pending.promise;
    }
    if (!force && this.dirCache.has(relativePath)) return this.dirCache.get(relativePath)!;
    const dir = relativePath ? this.root.join(relativePath) : this.root;
    const entry = { promise: undefined as unknown as Promise<ReadDirResult>, dirty: false };
    this.loadingDirs.add(relativePath);
    entry.promise = (async () => {
      try {
        while (true) {
          entry.dirty = false;
          try {
            const outcome = await this.rpc.readDir(
              { root: this.root, dir },
              this.watchAbort.signal,
            );
            const result = markReadDirPathsRaw(unwrapFsRpcOutcome(outcome));
            this.watchAbort.signal.throwIfAborted();
            if (entry.dirty) continue;
            this.dirCache.set(relativePath, result);
            this.dirErrors.delete(relativePath);
            return result;
          } catch (error) {
            this.watchAbort.signal.throwIfAborted();
            if (entry.dirty) continue;
            this.dirCache.delete(relativePath);
            this.dirErrors.set(
              relativePath,
              error instanceof Error ? error.message : String(error),
            );
            throw error;
          }
        }
      } finally {
        this.pendingDirs.delete(relativePath);
        this.loadingDirs.delete(relativePath);
      }
    })();
    this.pendingDirs.set(relativePath, entry);
    return entry.promise;
  }

  async searchFiles(query: string, signal?: AbortSignal): Promise<SearchFilesResult> {
    this.watchAbort.signal.throwIfAborted();
    const combinedSignal = signal
      ? AbortSignal.any([signal, this.watchAbort.signal])
      : this.watchAbort.signal;
    const outcome = await this.rpc.searchFiles({ root: this.root, query }, combinedSignal);
    return unwrapFsRpcOutcome(outcome);
  }
}
