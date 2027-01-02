import { onServiceInit } from "@harness/di";
import { randomUUID } from "node:crypto";
import { constants, createWriteStream, type BigIntStats } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { getCurrentScope, onScopeDispose } from "reactivity";
import {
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
import { mapNodeFsError, NodeFsError } from "./errors.ts";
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

export class NodeFsService implements Required<FsOperations<string>> {
  private readonly platform: "posix" | "win32" = process.platform === "win32" ? "win32" : "posix";
  private readonly watcher: NodeFsWatcher;
  private readonly lifetime = new AbortController();
  private instanceId: string | undefined;
  private instanceIdPromise: Promise<string> | undefined;
  private mutations: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: NodeFsServiceOptions = {}) {
    this.watcher = new NodeFsWatcher({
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
    if (!this.instanceId) {
      throw new Error("NodeFsService is not initialized; await scope.ready() or an operation first");
    }
    return this.instanceId;
  }

  async ensureInstanceId(): Promise<string> {
    if (this.instanceId) return this.instanceId;
    this.instanceIdPromise ??= resolveFsInstanceId(this.options).then((id) => {
      this.instanceId = id;
      return id;
    });
    return await this.instanceIdPromise;
  }

  dispose(): void {
    this.lifetime.abort();
    this.watcher.dispose();
  }

  private mutate<T>(action: () => Promise<T>): Promise<T> {
    const result = this.mutations.then(action);
    this.mutations = result.catch(() => {});
    return result;
  }

  private normalizeNativePath(rawPath: string): string {
    this.lifetime.signal.throwIfAborted();
    try {
      return normalizeOsPathString(this.platform, rawPath, false);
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
    return this.mutate(async () => {
      signal?.throwIfAborted();
      const expectedVersion = options?.expectedVersion;
      const create = options?.create ?? false;
      const overwrite = options?.overwrite ?? true;

      if (isRootOsPathString(this.platform, target)) {
        throw new NodeFsError({
          kind: "invalid-path",
          message: `Cannot write filesystem root: ${target}`,
        });
      }

      if (create && expectedVersion === undefined) {
        try {
          await fs.mkdir(path.dirname(target), { recursive: true });
        } catch (error) {
          mapNodeFsError(error);
        }
      }

      let targetLstat: BigIntStats | undefined;
      try {
        targetLstat = await fs.lstat(target, { bigint: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          mapNodeFsError(error);
        }
      }

      if (targetLstat !== undefined && !overwrite && expectedVersion === undefined) {
        throw new NodeFsError({
          kind: "already-exists",
          message: `File already exists and overwrite is false: ${target}`,
        });
      }

      if (targetLstat !== undefined && targetLstat.isDirectory()) {
        throw new NodeFsError({
          kind: "invalid-path",
          message: `Path is a directory: ${target}`,
        });
      }

      // Non-regular targets (e.g., symlinks, FIFOs, devices) cannot be atomically replaced via rename.
      if (targetLstat !== undefined && !targetLstat.isFile()) {
        let handle: fs.FileHandle;
        try {
          handle = await fs.open(target, "r+");
        } catch (error) {
          mapNodeFsError(error);
        }
        try {
          const currentStat = await handle.stat({ bigint: true });
          if (currentStat.isDirectory()) {
            throw new NodeFsError({
              kind: "invalid-path",
              message: `Path is a directory: ${target}`,
            });
          }
          if (expectedVersion !== undefined) {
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
          }
          await handle.writeFile(bytes, { signal });
          await handle.truncate(bytes.byteLength);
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
      }

      if (targetLstat === undefined && (expectedVersion !== undefined || !create)) {
        throw new NodeFsError({
          kind: "not-found",
          message: `File not found: ${target}`,
        });
      }

      if (targetLstat !== undefined) {
        if (expectedVersion !== undefined) {
          const actualVersion = formatVersion(instanceId, targetLstat);
          if (actualVersion !== expectedVersion) {
            throw new NodeFsError({
              kind: "conflict",
              message: "File has been modified on disk",
              actualVersion,
            });
          }
        }
        try {
          await fs.access(target, constants.W_OK);
        } catch (error) {
          mapNodeFsError(error);
        }
      }

      const tempPath = path.join(
        path.dirname(target),
        `.${path.basename(target)}.tmp-${process.pid}-${randomUUID()}`,
      );
      let tempHandle: fs.FileHandle | undefined;
      try {
        tempHandle = await fs.open(tempPath, "wx", targetLstat ? 0o600 : 0o666);
        await tempHandle.writeFile(bytes, { signal });
        await tempHandle.sync();
        await tempHandle.close();
        tempHandle = undefined;

        if (targetLstat !== undefined) {
          await fs.chmod(tempPath, Number(targetLstat.mode) & 0o7777);
        }

        if (expectedVersion !== undefined) {
          const currentStat = await fs.stat(target, { bigint: true });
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
        }

        if (targetLstat === undefined && !overwrite) {
          try {
            await fs.link(tempPath, target);
            // Unlink tempPath before stat() so ctimeNs reflects the final link count.
            await fs.unlink(tempPath);
          } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            if (code === "EEXIST") {
              throw new NodeFsError({
                kind: "already-exists",
                message: `File already exists and overwrite is false: ${target}`,
              });
            }
            if (code === "EPERM" || code === "EXDEV" || code === "ENOTSUP") {
              const race = await fs.lstat(target).catch(() => undefined);
              if (race) {
                throw new NodeFsError({
                  kind: "already-exists",
                  message: `File already exists and overwrite is false: ${target}`,
                });
              }
              await fs.rename(tempPath, target);
            } else {
              throw error;
            }
          }
        } else {
          await fs.rename(tempPath, target);
        }

        const stat = await fs.stat(target, { bigint: true });
        return {
          size: Number(stat.size),
          mtimeMs: Number(stat.mtimeNs) / 1e6,
          version: formatVersion(instanceId, stat),
        };
      } catch (error) {
        mapNodeFsError(error);
      } finally {
        if (tempHandle) {
          await tempHandle.close().catch(() => {});
        }
        await fs.unlink(tempPath).catch(() => {});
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
    return this.mutate(async () => {
      signal?.throwIfAborted();
      if (isRootOsPathString(this.platform, target)) {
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
              path: normalizeOsPathString(this.platform, fullPath, false),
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
    return this.mutate(async () => {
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
    if (isRootOsPathString(this.platform, from) || isRootOsPathString(this.platform, to)) {
      throw new NodeFsError({ kind: "invalid-path", message: "Cannot rename filesystem root" });
    }
    const instanceId = await this.ensureInstanceId();
    return this.mutate(async () => {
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
    if (isRootOsPathString(this.platform, target)) {
      throw new NodeFsError({
        kind: "invalid-path",
        message: `Cannot delete filesystem root: ${target}`,
      });
    }
    return this.mutate(async () => {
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

  async realpath(nativePath: string, signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted();
    const target = this.normalizeNativePath(nativePath);
    try {
      const resolved = await fs.realpath(target);
      signal?.throwIfAborted();
      return this.normalizeNativePath(resolved);
    } catch (error) {
      mapNodeFsError(error);
    }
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
      ? AbortSignal.any([this.lifetime.signal, signal])
      : this.lifetime.signal;
    yield* this.watcher.watchStream(normalizedTargets, combined);
  }
}
