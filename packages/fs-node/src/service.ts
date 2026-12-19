import { onServiceInit } from "@harness/di";
import { constants, createWriteStream, type BigIntStats } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { getCurrentScope, onScopeDispose } from "reactivity";
import {
  InvalidOsPathError,
  isRootOsPathString,
  normalizeOsPathString,
  type FsDirEntry,
  type FsEntryType,
  type FsOperations,
  type FsReadDirOptions,
  type FsReadDirResult,
  type FsReadOptions,
  type FsReadResult,
  type FsStat,
  type FsWatchEvent,
  type FsWatchTarget,
  type FsWriteOptions,
  type FsWriteResult,
} from "@harness/fs/types";
import { NodeFsError } from "./errors.ts";
import { resolveFsInstanceId, type ResolveFsInstanceIdOptions } from "./instance-id.ts";
import { NodeFsWatcher } from "./watcher.ts";

const DEFAULT_MAX_DIR_ENTRIES = 2000;

export type NodeDirEntry = FsDirEntry<string>;
export type NodeReadDirResult = FsReadDirResult<string>;
export type NodeWatchTarget = FsWatchTarget<string>;
export type NodeWatchEvent = FsWatchEvent<string>;

export interface NodeFsServiceOptions extends ResolveFsInstanceIdOptions {
  readonly watcherCloseGraceMs?: number;
  readonly watcherDebounceMs?: number;
}

function formatVersion(instanceId: string, stat: BigIntStats): string {
  return `${instanceId}:${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
}

function mapNodeFsError(error: unknown): never {
  if (error instanceof NodeFsError) throw error;
  if (error instanceof InvalidOsPathError) {
    throw new NodeFsError({ kind: "invalid-path", message: error.message }, { cause: error });
  }
  if (error instanceof Error && error.name === "AbortError") throw error;
  const errno = error as NodeJS.ErrnoException;
  const message = error instanceof Error ? error.message : String(error);
  switch (errno?.code) {
    case "ENOENT":
      throw new NodeFsError({ kind: "not-found", message }, { cause: error });
    case "EACCES":
    case "EPERM":
      throw new NodeFsError({ kind: "permission", message }, { cause: error });
    case "EROFS":
      throw new NodeFsError({ kind: "permission", message, readonly: true }, { cause: error });
    case "EEXIST":
      throw new NodeFsError({ kind: "already-exists", message }, { cause: error });
    case "EXDEV":
      throw new NodeFsError({ kind: "cross-target", message }, { cause: error });
    case "EISDIR":
    case "ERR_FS_EISDIR":
    case "ENOTDIR":
    case "ENOTEMPTY":
    case "EINVAL":
    case "ENAMETOOLONG":
      throw new NodeFsError({ kind: "invalid-path", message }, { cause: error });
    default:
      throw error;
  }
}

export class NodeFsService implements Required<FsOperations<string>> {
  readonly #platform: "posix" | "win32" = process.platform === "win32" ? "win32" : "posix";
  readonly #options: NodeFsServiceOptions;
  readonly #watcher: NodeFsWatcher;
  readonly #lifetime = new AbortController();
  #instanceId: string | undefined;
  #instanceIdPromise: Promise<string> | undefined;
  #mutations: Promise<unknown> = Promise.resolve();

  constructor(options: NodeFsServiceOptions = {}) {
    this.#options = options;
    this.#watcher = new NodeFsWatcher({
      getInstanceId: () => this.fsInstanceId,
      closeGraceMs: options.watcherCloseGraceMs,
      debounceMs: options.watcherDebounceMs,
    });
    if (getCurrentScope()) {
      onServiceInit(async () => {
        await this.ensureInstanceId();
      });
      onScopeDispose(() => {
        this.dispose();
      });
    }
  }

  get fsInstanceId(): string {
    if (!this.#instanceId) {
      throw new Error("NodeFsService is not initialized; await scope.ready() or an operation first");
    }
    return this.#instanceId;
  }

  async ensureInstanceId(): Promise<string> {
    if (this.#instanceId) return this.#instanceId;
    this.#instanceIdPromise ??= resolveFsInstanceId(this.#options).then((id) => {
      this.#instanceId = id;
      return id;
    });
    return await this.#instanceIdPromise;
  }

  dispose(): void {
    this.#lifetime.abort();
    this.#watcher.dispose();
  }

  #mutate<T>(action: () => Promise<T>): Promise<T> {
    const result = this.#mutations.then(action);
    this.#mutations = result.catch(() => {});
    return result;
  }

  private normalizeNativePath(rawPath: string): string {
    this.#lifetime.signal.throwIfAborted();
    try {
      return normalizeOsPathString(this.#platform, rawPath, false);
    } catch (error) {
      mapNodeFsError(error);
    }
  }

  async stat(nativePath: string, signal?: AbortSignal): Promise<FsStat> {
    signal?.throwIfAborted();
    const target = this.normalizeNativePath(nativePath);
    const instanceId = await this.ensureInstanceId();
    signal?.throwIfAborted();
    try {
      const st = await fs.stat(target, { bigint: true });
      const type: FsEntryType = st.isFile()
        ? "file"
        : st.isDirectory()
          ? "directory"
          : "other";
      const writable = await fs.access(target, constants.W_OK).then(
        () => true,
        (err) => {
          const code = (err as NodeJS.ErrnoException).code;
          return code === "EACCES" || code === "EPERM" || code === "EROFS" ? false : undefined;
        },
      );
      return {
        type,
        size: Number(st.size),
        mtimeMs: Number(st.mtimeNs) / 1e6,
        ...(type === "file" ? { version: formatVersion(instanceId, st) } : {}),
        ...(writable !== undefined ? { writable } : {}),
      };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ELOOP") {
        const lstat = await fs.lstat(target, { bigint: true }).catch(() => undefined);
        if (lstat?.isSymbolicLink()) {
          return {
            type: "symlink",
            size: Number(lstat.size),
            mtimeMs: Number(lstat.mtimeNs) / 1e6,
          };
        }
      }
      mapNodeFsError(error);
    }
  }

  async read(
    nativePath: string,
    options?: FsReadOptions,
    signal?: AbortSignal,
  ): Promise<FsReadResult> {
    signal?.throwIfAborted();
    const target = this.normalizeNativePath(nativePath);
    const instanceId = await this.ensureInstanceId();
    signal?.throwIfAborted();
    let handle: fs.FileHandle;
    try {
      handle = await fs.open(target, "r");
    } catch (error) {
      mapNodeFsError(error);
    }
    try {
      const st = await handle.stat({ bigint: true });
      if (st.isDirectory()) {
        throw new NodeFsError({ kind: "invalid-path", message: `Path is a directory: ${target}` });
      }
      const size = Number(st.size);
      const mtimeMs = Number(st.mtimeNs) / 1e6;
      const version = formatVersion(instanceId, st);
      if (options?.maxBytes !== undefined && st.size > BigInt(options.maxBytes)) {
        return {
          bytes: new Uint8Array(0),
          size,
          mtimeMs,
          version,
          tooLarge: true,
        };
      }
      const buffer = await handle.readFile({ signal });
      return {
        bytes: new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength),
        size,
        mtimeMs,
        version,
        tooLarge: false,
      };
    } catch (error) {
      mapNodeFsError(error);
    } finally {
      await handle.close();
    }
  }

  async readStream(nativePath: string, signal?: AbortSignal): Promise<ReadableStream<Uint8Array>> {
    signal?.throwIfAborted();
    const target = this.normalizeNativePath(nativePath);
    // Open and validate before returning the stream so ENOENT/EACCES/EISDIR reject
    // synchronously in the RPC call before WebTransportServer issues a binaryTicket.
    let handle: fs.FileHandle;
    try {
      handle = await fs.open(target, "r");
    } catch (error) {
      mapNodeFsError(error);
    }
    try {
      const st = await handle.stat({ bigint: true });
      if (st.isDirectory()) {
        throw new NodeFsError({ kind: "invalid-path", message: `Path is a directory: ${target}` });
      }
    } catch (error) {
      await handle.close().catch(() => {});
      mapNodeFsError(error);
    }

    const nodeStream = handle.createReadStream({ autoClose: true });
    if (signal) {
      const onAbort = () =>
        nodeStream.destroy(signal.reason ?? new DOMException("Aborted", "AbortError"));
      signal.addEventListener("abort", onAbort, { once: true });
      nodeStream.once("close", () => signal.removeEventListener("abort", onAbort));
    }
    return Readable.toWeb(nodeStream) as unknown as ReadableStream<Uint8Array>;
  }

  async write(
    nativePath: string,
    bytes: Uint8Array,
    options?: FsWriteOptions,
    signal?: AbortSignal,
  ): Promise<FsWriteResult> {
    signal?.throwIfAborted();
    const target = this.normalizeNativePath(nativePath);
    const instanceId = await this.ensureInstanceId();
    return this.#mutate(async () => {
      signal?.throwIfAborted();
      const expectedVersion = options?.expectedVersion;
      const create = options?.create ?? false;
      const overwrite = options?.overwrite ?? true;

      if (isRootOsPathString(this.#platform, target)) {
        throw new NodeFsError({
          kind: "invalid-path",
          message: `Cannot write filesystem root: ${target}`,
        });
      }

      let flag: string;
      if (expectedVersion !== undefined) {
        flag = "r+";
      } else if (create) {
        try {
          await fs.mkdir(path.dirname(target), { recursive: true });
        } catch (error) {
          mapNodeFsError(error);
        }
        flag = overwrite ? "w" : "wx";
      } else if (!overwrite) {
        try {
          await fs.lstat(target);
        } catch (error) {
          mapNodeFsError(error);
        }
        throw new NodeFsError({
          kind: "already-exists",
          message: `File already exists and overwrite is false: ${target}`,
        });
      } else {
        flag = "r+";
      }

      let handle: fs.FileHandle;
      try {
        handle = await fs.open(target, flag);
      } catch (error) {
        mapNodeFsError(error);
      }

      try {
        if (expectedVersion !== undefined) {
          const currentStat = await handle.stat({ bigint: true });
          if (currentStat.isDirectory()) {
            throw new NodeFsError({
              kind: "invalid-path",
              message: `Path is a directory: ${target}`,
            });
          }
          if (!currentStat.isFile()) {
            throw new NodeFsError({
              kind: "unsupported",
              message: `Conditional write is only supported for regular files: ${target}`,
            });
          }
          const actualVersion = formatVersion(instanceId, currentStat);
          if (actualVersion !== expectedVersion) {
            throw new NodeFsError({
              kind: "conflict",
              message: "File has been modified on disk",
              actualVersion,
            });
          }
        } else if (flag === "r+") {
          const currentStat = await handle.stat({ bigint: true });
          if (currentStat.isDirectory()) {
            throw new NodeFsError({
              kind: "invalid-path",
              message: `Path is a directory: ${target}`,
            });
          }
        }
        await handle.writeFile(bytes, { signal });
        if (flag === "r+") {
          await handle.truncate(bytes.byteLength);
        }
        const stat = await handle.stat({ bigint: true });
        return {
          size: Number(stat.size),
          mtimeMs: Number(stat.mtimeNs) / 1e6,
          version: formatVersion(instanceId, stat),
        };
      } catch (error) {
        mapNodeFsError(error);
      } finally {
        await handle.close();
      }
    });
  }

  async writeStream(
    nativePath: string,
    stream: ReadableStream<Uint8Array>,
    signal?: AbortSignal,
  ): Promise<FsWriteResult> {
    signal?.throwIfAborted();
    const target = this.normalizeNativePath(nativePath);
    const instanceId = await this.ensureInstanceId();
    return this.#mutate(async () => {
      signal?.throwIfAborted();
      if (isRootOsPathString(this.#platform, target)) {
        throw new NodeFsError({
          kind: "invalid-path",
          message: `Cannot write filesystem root: ${target}`,
        });
      }
      try {
        await fs.mkdir(path.dirname(target), { recursive: true });
        await pipeline(Readable.fromWeb(stream as any), createWriteStream(target), { signal });
        const stat = await fs.stat(target, { bigint: true });
        return {
          size: Number(stat.size),
          mtimeMs: Number(stat.mtimeNs) / 1e6,
          version: formatVersion(instanceId, stat),
        };
      } catch (error) {
        mapNodeFsError(error);
      }
    });
  }

  async readDir(
    nativePath: string,
    options?: FsReadDirOptions,
    signal?: AbortSignal,
  ): Promise<NodeReadDirResult> {
    signal?.throwIfAborted();
    const target = this.normalizeNativePath(nativePath);
    const maxEntries = options?.maxEntries ?? DEFAULT_MAX_DIR_ENTRIES;
    let dirents;
    try {
      dirents = await fs.readdir(target, { withFileTypes: true });
    } catch (error) {
      mapNodeFsError(error);
    }

    const truncated = dirents.length > maxEntries;
    const slice = truncated ? dirents.slice(0, maxEntries) : dirents;

    const entries = (
      await Promise.all(
        slice.map(async (dirent): Promise<NodeDirEntry | null> => {
          const fullPath = path.join(target, dirent.name);
          const type: FsEntryType = dirent.isDirectory()
            ? "directory"
            : dirent.isFile()
              ? "file"
              : dirent.isSymbolicLink()
                ? "symlink"
                : "other";
          try {
            const st = await fs.lstat(fullPath);
            return {
              path: normalizeOsPathString(this.#platform, fullPath, false),
              name: dirent.name,
              type,
              size: st.size,
              mtimeMs: st.mtimeMs,
            };
          } catch {
            return null;
          }
        }),
      )
    ).filter((entry): entry is NodeDirEntry => entry !== null);

    entries.sort((a, b) => {
      if (a.type !== b.type) {
        if (a.type === "directory") return -1;
        if (b.type === "directory") return 1;
      }
      return a.name.localeCompare(b.name);
    });

    return { entries, truncated };
  }

  async mkdir(nativePath: string, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted();
    const target = this.normalizeNativePath(nativePath);
    return this.#mutate(async () => {
      signal?.throwIfAborted();
      try {
        await fs.mkdir(target, { recursive: true });
      } catch (error) {
        mapNodeFsError(error);
      }
    });
  }

  async rename(
    fromNativePath: string,
    toNativePath: string,
    options?: { readonly expectedVersion?: string },
    signal?: AbortSignal,
  ): Promise<{ readonly path: string; readonly version?: string }> {
    signal?.throwIfAborted();
    const from = this.normalizeNativePath(fromNativePath);
    const to = this.normalizeNativePath(toNativePath);
    if (isRootOsPathString(this.#platform, from) || isRootOsPathString(this.#platform, to)) {
      throw new NodeFsError({ kind: "invalid-path", message: "Cannot rename filesystem root" });
    }
    const instanceId = await this.ensureInstanceId();
    return this.#mutate(async () => {
      signal?.throwIfAborted();
      try {
        const occupied = await fs.lstat(to).catch((error) => {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
          throw error;
        });
        if (occupied && from !== to) {
          const source = await fs.lstat(from);
          const names = await fs.readdir(path.dirname(to));
          if (
            source.dev !== occupied.dev ||
            source.ino !== occupied.ino ||
            names.includes(path.basename(to))
          ) {
            throw new NodeFsError({
              kind: "already-exists",
              message: `Destination already exists: ${to}`,
            });
          }
        }
        const before =
          options?.expectedVersion === undefined
            ? undefined
            : await fs.stat(from, { bigint: true });
        if (before && formatVersion(instanceId, before) !== options!.expectedVersion) {
          throw new NodeFsError({
            kind: "conflict",
            message: "File has been modified on disk",
            actualVersion: formatVersion(instanceId, before),
          });
        }
        await fs.rename(from, to);
        const after = before
          ? await fs.stat(to, { bigint: true }).catch(() => undefined)
          : undefined;
        // Rename updates ctime; advance version only when content and inode identity stay unchanged.
        const unchanged =
          before !== undefined &&
          after !== undefined &&
          before.dev === after.dev &&
          before.ino === after.ino &&
          before.size === after.size &&
          before.mtimeNs === after.mtimeNs;
        return {
          path: to,
          ...(unchanged ? { version: formatVersion(instanceId, after) } : {}),
        };
      } catch (error) {
        mapNodeFsError(error);
      }
    });
  }

  async delete(
    nativePath: string,
    options?: { readonly recursive?: boolean },
    signal?: AbortSignal,
  ): Promise<boolean> {
    signal?.throwIfAborted();
    const target = this.normalizeNativePath(nativePath);
    if (isRootOsPathString(this.#platform, target)) {
      throw new NodeFsError({
        kind: "invalid-path",
        message: `Cannot delete filesystem root: ${target}`,
      });
    }
    return this.#mutate(async () => {
      signal?.throwIfAborted();
      try {
        await fs.rm(target, { recursive: options?.recursive ?? false });
        return true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          return false;
        }
        mapNodeFsError(error);
      }
    });
  }

  async *watch(
    targets: readonly NodeWatchTarget[],
    signal?: AbortSignal,
  ): AsyncIterable<NodeWatchEvent> {
    await this.ensureInstanceId();
    const normalizedTargets = targets.map((t) => ({
      path: this.normalizeNativePath(t.path),
      recursive: t.recursive,
      exclude: t.exclude,
    }));
    const combined = signal
      ? AbortSignal.any([this.#lifetime.signal, signal])
      : this.#lifetime.signal;
    yield* this.#watcher.watchStream(normalizedTargets, combined);
  }
}
