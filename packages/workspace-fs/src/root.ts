import { inject } from "@harness/di";
import { RpcClientService } from "@harness/rpc";
import { StreamClientService } from "@harness/stream";
import { workspaceNodeId } from "./node-id.ts";
import {
  WorkspaceRpcContract,
  WorkspaceStreamContract,
  type ReadDirResult,
  type ReadFileResult,
  type WorkspaceEntry,
  type WorkspaceWatchEvent,
} from "./rpc.ts";
import { onScopeDispose, reactive } from "vue";

export interface FileTreeState {
  expandedIds: string[];
  selectedIds: string[];
}

export type FileChangeListener = (event: WorkspaceWatchEvent, sourceRoot: string) => void;

export { parseWorkspaceNodeId, workspaceNodeId } from "./node-id.ts";

export class WorkspaceRootService {
  readonly root: string;
  private readonly rpc = inject(RpcClientService).use(WorkspaceRpcContract);
  private readonly stream = inject(StreamClientService).use(WorkspaceStreamContract);

  private readonly dirCache = reactive(new Map<string, ReadDirResult>());
  private readonly dirErrors = reactive(new Map<string, string>());
  private readonly loadingDirs = reactive(new Set<string>());
  private readonly changeListeners = new Set<FileChangeListener>();
  private readonly watchAbort = new AbortController();

  constructor(root: string) {
    this.root = root;
    this.startWatcher();
    onScopeDispose(() => {
      this.watchAbort.abort();
      this.changeListeners.clear();
    });
  }

  private startWatcher(): void {
    void (async () => {
      try {
        for await (const event of this.stream.watchRoots(
          { roots: [this.root] },
          this.watchAbort.signal,
        )) {
          if (this.watchAbort.signal.aborted) break;
          this.handleWatchEvent(event);
        }
      } catch {
        // stream closed or aborted
      }
    })();
  }

  private handleWatchEvent(event: WorkspaceWatchEvent): void {
    const parts = event.relativePath.split("/").filter(Boolean);
    const parentRel = parts.slice(0, -1).join("/");

    if (
      event.type === "add" ||
      event.type === "unlink" ||
      event.type === "addDir" ||
      event.type === "unlinkDir"
    ) {
      if (this.dirCache.has(parentRel) || this.dirErrors.has(parentRel)) {
        void this.loadDir(parentRel, true).catch(() => {});
      }
    }

    for (const listener of this.changeListeners) {
      listener(event, this.root);
    }
  }

  onFileChange(listener: FileChangeListener): () => void {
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

  async loadDir(relativePath = "", force = false): Promise<ReadDirResult> {
    if (!force && this.dirCache.has(relativePath)) {
      return this.dirCache.get(relativePath)!;
    }
    if (this.loadingDirs.has(relativePath)) {
      return this.dirCache.get(relativePath) ?? { entries: [], truncated: false };
    }
    this.loadingDirs.add(relativePath);
    try {
      const result = await this.rpc.readDir({ root: this.root, relativePath });
      this.dirCache.set(relativePath, result);
      this.dirErrors.delete(relativePath);
      return result;
    } catch (error) {
      this.dirCache.delete(relativePath);
      this.dirErrors.set(relativePath, error instanceof Error ? error.message : String(error));
      throw error;
    } finally {
      this.loadingDirs.delete(relativePath);
    }
  }

  searchFiles(query: string, signal?: AbortSignal): Promise<{ paths: string[]; truncated: boolean }> {
    return this.rpc.searchFiles({ root: this.root, query }, signal);
  }

  async readFile(relativePath: string): Promise<ReadFileResult> {
    return await this.rpc.readFile({ root: this.root, relativePath });
  }

  async writeFile(
    relativePath: string,
    content: string,
    expectedMtimeMs?: number,
  ): Promise<{ mtimeMs: number; size: number }> {
    return await this.rpc.writeFile({
      root: this.root,
      relativePath,
      content,
      expectedMtimeMs,
    });
  }

  async createFile(relativePath: string, content = ""): Promise<void> {
    await this.rpc.createFile({ root: this.root, relativePath, content });
    const parentRel = relativePath.split("/").slice(0, -1).join("/");
    await this.loadDir(parentRel, true);
  }

  async createDir(relativePath: string): Promise<void> {
    await this.rpc.createDir({ root: this.root, relativePath });
    const parentRel = relativePath.split("/").slice(0, -1).join("/");
    await this.loadDir(parentRel, true);
  }

  async renamePath(oldRelativePath: string, newRelativePath: string): Promise<void> {
    await this.rpc.renamePath({ root: this.root, oldRelativePath, newRelativePath });
    const oldParent = oldRelativePath.split("/").slice(0, -1).join("/");
    const newParent = newRelativePath.split("/").slice(0, -1).join("/");
    void this.loadDir(oldParent, true).catch(console.error);
    if (newParent !== oldParent) {
      void this.loadDir(newParent, true).catch(console.error);
    }
  }

  async deletePath(relativePath: string): Promise<void> {
    await this.rpc.deletePath({ root: this.root, relativePath });
    const parentRel = relativePath.split("/").slice(0, -1).join("/");
    await this.loadDir(parentRel, true);
  }
}
