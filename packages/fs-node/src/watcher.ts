import {
  existsSync,
  lstatSync,
  readdirSync,
  realpathSync,
  watch,
  type BigIntStats,
  type FSWatcher,
} from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  compileExcludeRules,
  excludeCacheKey,
  isRelativePathExcluded,
  toAsciiLowerCase,
  type CompiledExcludeRule,
} from "@harness/fs/types";

export type NodeWatchTarget = {
  readonly path: string;
  readonly recursive: boolean;
  readonly exclude?: readonly string[];
};

export type NodeWatchEvent =
  | {
      readonly type: "add" | "change" | "unlink" | "addDir" | "unlinkDir";
      readonly path: string;
      readonly version?: string;
    }
  | {
      readonly type: "reset" | "overflow";
      readonly path: string;
      readonly reason?: string;
    };

export interface NodeFsWatcherOptions {
  readonly getInstanceId: () => string;
  readonly closeGraceMs?: number;
  readonly debounceMs?: number;
}

const DEFAULT_CLOSE_GRACE_MS = 500;
const DEFAULT_DEBOUNCE_MS = 50;

function formatStatVersion(instanceId: string, stat: BigIntStats): string {
  return `${instanceId}:${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
}

function tryRealpathSync(target: string): string | undefined {
  try {
    return realpathSync(target);
  } catch {
    return undefined;
  }
}

function isWithinNativeDir(candidate: string, root: string): boolean {
  const rel = path.relative(root, candidate);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function sameFileName(a: string, b: string): boolean {
  if (a === b) return true;
  if (process.platform === "win32" || process.platform === "darwin") {
    return toAsciiLowerCase(a) === toAsciiLowerCase(b);
  }
  return false;
}

/**
 * Collect every prefix along `absPath` whose final component is a symbolic link
 * (e.g. `/symlink/packages/app` returns `["/symlink"]` plus any OS root symlinks).
 */
function findSymlinkPrefixes(absPath: string): string[] {
  const prefixes: string[] = [];
  const parsed = path.parse(absPath);
  const rest = absPath.slice(parsed.root.length);
  const parts = rest.split(path.sep).filter(Boolean);
  let current = parsed.root;
  for (const part of parts) {
    current = current === parsed.root ? `${parsed.root}${part}` : path.join(current, part);
    try {
      if (lstatSync(current).isSymbolicLink()) {
        prefixes.push(current);
      }
    } catch {
      // Prefix disappeared during scan; stop walking deeper.
      break;
    }
  }
  return prefixes;
}

class SymlinkAncestorMonitor {
  private readonly absPath: string;
  private readonly onTargetChange: (nextRealPath: string | undefined) => void;
  private currentRealPath: string | undefined;
  private watchers: FSWatcher[] = [];
  private disposed = false;

  constructor(
    absPath: string,
    initialRealPath: string | undefined,
    onTargetChange: (nextRealPath: string | undefined) => void,
  ) {
    this.absPath = absPath;
    this.currentRealPath = initialRealPath;
    this.onTargetChange = onTargetChange;
    this.refresh();
  }

  refresh(): void {
    this.closeWatchers();
    if (this.disposed) return;

    const real = tryRealpathSync(this.absPath);
    if (real !== undefined && real === this.absPath) {
      return;
    }

    const prefixes = findSymlinkPrefixes(this.absPath);
    const byParent = new Map<string, Set<string>>();
    for (const prefix of prefixes) {
      const parentDir = path.dirname(prefix);
      const linkName = path.basename(prefix);
      let names = byParent.get(parentDir);
      if (!names) {
        names = new Set();
        byParent.set(parentDir, names);
      }
      names.add(linkName);
    }

    for (const [parentDir, linkNames] of byParent) {
      const watchDir = tryRealpathSync(parentDir) ?? parentDir;
      try {
        const w = watch(watchDir, { recursive: false }, (_eventType, rawFilename) => {
          if (this.disposed) return;
          if (rawFilename) {
            const name = String(rawFilename);
            let matches = false;
            for (const candidate of linkNames) {
              if (sameFileName(name, candidate)) {
                matches = true;
                break;
              }
            }
            if (!matches) return;
          }
          this.checkTarget();
        });
        w.on("error", () => {});
        this.watchers.push(w);
      } catch {
        // Unwatchable system ancestor (e.g. restricted '/') must not break inner symlink watches.
      }
    }
  }

  private checkTarget(): void {
    if (this.disposed) return;
    const nextRealPath = tryRealpathSync(this.absPath);
    if (nextRealPath === this.currentRealPath) return;
    this.currentRealPath = nextRealPath;
    this.onTargetChange(nextRealPath);
    if (nextRealPath !== undefined) {
      this.refresh();
    }
  }

  private closeWatchers(): void {
    for (const w of this.watchers) {
      try {
        w.close();
      } catch {}
    }
    this.watchers = [];
  }

  dispose(): void {
    this.disposed = true;
    this.closeWatchers();
  }
}

interface RecursiveWatcherEntry {
  readonly key: string;
  readonly absRoot: string;
  readonly excludeRules: readonly CompiledExcludeRule[];
  readonly listeners: Set<(event: NodeWatchEvent) => void>;
  realRoot: string | undefined;
  watcher: FSWatcher | undefined;
  symlinkMonitor: SymlinkAncestorMonitor | undefined;
  closeTimer: ReturnType<typeof setTimeout> | undefined;
  knownFiles: Set<string>;
  knownDirs: Set<string>;
  closed: boolean;
}

interface FileListener {
  readonly fileName: string;
  readonly absPath: string;
  knownExists: boolean;
  readonly onEvent: (event: NodeWatchEvent) => void;
}

interface ParentDirWatcherEntry {
  readonly absParentDir: string;
  readonly listeners: Set<FileListener>;
  realParentDir: string | undefined;
  watcher: FSWatcher | undefined;
  symlinkMonitor: SymlinkAncestorMonitor | undefined;
  closeTimer: ReturnType<typeof setTimeout> | undefined;
  closed: boolean;
}

export class NodeFsWatcher {
  private readonly getInstanceId: () => string;
  private readonly closeGraceMs: number;
  private readonly debounceMs: number;
  private readonly recursiveEntries = new Map<string, RecursiveWatcherEntry>();
  private readonly parentDirEntries = new Map<string, ParentDirWatcherEntry>();
  private readonly subscriptions = new Set<() => void>();
  private disposed = false;

  constructor(options: NodeFsWatcherOptions) {
    this.getInstanceId = options.getInstanceId;
    this.closeGraceMs = options.closeGraceMs ?? DEFAULT_CLOSE_GRACE_MS;
    this.debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  }

  get activeRecursiveWatcherCount(): number {
    return this.recursiveEntries.size;
  }

  get activeParentWatcherCount(): number {
    return this.parentDirEntries.size;
  }

  subscribe(
    targets: readonly NodeWatchTarget[],
    onEvent: (event: NodeWatchEvent) => void,
  ): () => void {
    if (this.disposed) {
      throw new Error("NodeFsWatcher is disposed");
    }

    let active = true;
    const unsubs: Array<() => void> = [];
    const pending = new Map<string, NodeWatchEvent>();
    let debounceTimer: ReturnType<typeof setTimeout> | undefined;

    const flush = () => {
      debounceTimer = undefined;
      if (!active) return;
      const events = [...pending.values()];
      pending.clear();
      for (const event of events) {
        onEvent(event);
      }
    };

    const emit = (event: NodeWatchEvent) => {
      if (!active) return;
      // Reset and overflow signals must never be coalesced or delayed behind debounced file events.
      if (event.type === "reset" || event.type === "overflow") {
        onEvent(event);
        return;
      }
      pending.set(event.path, event);
      if (debounceTimer === undefined) {
        debounceTimer = setTimeout(flush, this.debounceMs);
      }
    };

    for (const target of targets) {
      const absTarget = path.resolve(target.path);
      if (target.recursive) {
        unsubs.push(this.attachRecursive(absTarget, target.exclude, emit));
      } else {
        unsubs.push(this.attachSingleFile(absTarget, emit));
      }
    }

    const unsubscribe = () => {
      if (!active) return;
      active = false;
      if (debounceTimer !== undefined) {
        clearTimeout(debounceTimer);
        debounceTimer = undefined;
      }
      pending.clear();
      for (const unsub of unsubs) unsub();
      unsubs.length = 0;
      this.subscriptions.delete(unsubscribe);
    };

    this.subscriptions.add(unsubscribe);
    return unsubscribe;
  }

  async *watchStream(
    targets: readonly NodeWatchTarget[],
    signal?: AbortSignal,
  ): AsyncIterable<NodeWatchEvent> {
    if (signal?.aborted) {
      throw signal.reason ?? new DOMException("Aborted", "AbortError");
    }
    const queue: NodeWatchEvent[] = [];
    let wake: (() => void) | undefined;
    const notify = () => {
      const fn = wake;
      wake = undefined;
      fn?.();
    };
    const unsubscribe = this.subscribe(targets, (event) => {
      queue.push(event);
      notify();
    });
    const onAbort = () => notify();
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      while (!signal?.aborted && !this.disposed) {
        if (queue.length > 0) {
          yield queue.shift()!;
          continue;
        }
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
    } finally {
      signal?.removeEventListener("abort", onAbort);
      unsubscribe();
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const unsub of Array.from(this.subscriptions)) {
      unsub();
    }
    this.subscriptions.clear();
    for (const entry of Array.from(this.recursiveEntries.values())) {
      this.closeRecursiveEntry(entry);
    }
    this.recursiveEntries.clear();
    for (const entry of Array.from(this.parentDirEntries.values())) {
      this.closeParentDirEntry(entry);
    }
    this.parentDirEntries.clear();
  }

  private findReusableRecursiveEntry(absFile: string): RecursiveWatcherEntry | undefined {
    for (const entry of this.recursiveEntries.values()) {
      if (entry.closed || entry.listeners.size === 0 || !entry.watcher) continue;
      if (!isWithinNativeDir(absFile, entry.absRoot)) continue;
      const relative = path.relative(entry.absRoot, absFile).split(path.sep).join("/");
      if (isRelativePathExcluded(relative, false, entry.excludeRules)) {
        // Never reuse a recursive watcher whose exclude rules filter out this file.
        continue;
      }
      return entry;
    }
    return undefined;
  }

  private attachSingleFile(
    absFile: string,
    onEvent: (event: NodeWatchEvent) => void,
  ): () => void {
    const reusable = this.findReusableRecursiveEntry(absFile);
    if (reusable) {
      const filteredListener = (event: NodeWatchEvent) => {
        if (event.type === "reset" || event.type === "overflow") {
          onEvent({ type: event.type, path: absFile, reason: event.reason });
          return;
        }
        if (
          event.path === absFile ||
          ((process.platform === "win32" || process.platform === "darwin") &&
            toAsciiLowerCase(event.path) === toAsciiLowerCase(absFile))
        ) {
          onEvent(event);
        }
      };
      if (reusable.closeTimer !== undefined) {
        clearTimeout(reusable.closeTimer);
        reusable.closeTimer = undefined;
      }
      reusable.listeners.add(filteredListener);
      return () => {
        reusable.listeners.delete(filteredListener);
        if (reusable.listeners.size === 0 && !reusable.closed) {
          this.scheduleRecursiveClose(reusable);
        }
      };
    }

    // Watch the parent directory non-recursively and filter by basename so atomic
    // write-temp-and-rename saves (vim, git, editors) always emit events.
    const absParentDir = path.dirname(absFile);
    const fileName = path.basename(absFile);
    let entry = this.parentDirEntries.get(absParentDir);
    if (!entry) {
      entry = this.createParentDirEntry(absParentDir);
      this.parentDirEntries.set(absParentDir, entry);
    } else if (entry.closeTimer !== undefined) {
      clearTimeout(entry.closeTimer);
      entry.closeTimer = undefined;
    }

    const listener: FileListener = {
      fileName,
      absPath: absFile,
      knownExists: existsSync(absFile),
      onEvent,
    };
    entry.listeners.add(listener);
    const currentEntry = entry;
    return () => {
      currentEntry.listeners.delete(listener);
      if (currentEntry.listeners.size === 0 && !currentEntry.closed) {
        this.scheduleParentDirClose(currentEntry);
      }
    };
  }

  private createParentDirEntry(absParentDir: string): ParentDirWatcherEntry {
    const entry: ParentDirWatcherEntry = {
      absParentDir,
      listeners: new Set(),
      realParentDir: tryRealpathSync(absParentDir),
      watcher: undefined,
      symlinkMonitor: undefined,
      closeTimer: undefined,
      closed: false,
    };

    const bindWatcher = (realDir: string | undefined) => {
      if (entry.watcher) {
        try {
          entry.watcher.close();
        } catch {}
        entry.watcher = undefined;
      }
      entry.realParentDir = realDir;
      if (entry.closed || !realDir) return;

      let observation = Promise.resolve();
      try {
        const w = watch(realDir, { recursive: false }, (_eventType, rawFilename) => {
          if (entry.closed) return;
          const changedName = rawFilename ? String(rawFilename) : undefined;
          const matched = [...entry.listeners].filter(
            (item) => changedName === undefined || sameFileName(changedName, item.fileName),
          );
          if (matched.length === 0) return;

          observation = observation
            .then(async () => {
              if (entry.closed) return;
              await Promise.all(
                matched.map(async (item) => {
                  const targetInReal = path.join(realDir, item.fileName);
                  try {
                    const stat = await fs.stat(targetInReal, { bigint: true });
                    if (entry.closed) return;
                    if (stat.isDirectory()) {
                      item.knownExists = true;
                      item.onEvent({ type: "addDir", path: item.absPath });
                    } else if (stat.isFile()) {
                      const wasKnown = item.knownExists;
                      item.knownExists = true;
                      item.onEvent({
                        type: wasKnown ? "change" : "add",
                        path: item.absPath,
                        version: formatStatVersion(this.getInstanceId(), stat),
                      });
                    }
                  } catch {
                    if (entry.closed) return;
                    item.knownExists = false;
                    item.onEvent({ type: "unlink", path: item.absPath });
                  }
                }),
              );
            })
            .catch(() => {});
        });
        w.on("error", (err) => {
          if (entry.closed) return;
          const code = (err as NodeJS.ErrnoException).code;
          const type = code === "ENOSPC" ? "overflow" : "reset";
          for (const item of entry.listeners) {
            item.onEvent({ type, path: item.absPath, reason: err.message });
          }
        });
        entry.watcher = w;
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        for (const item of entry.listeners) {
          item.onEvent({ type: "reset", path: item.absPath, reason });
        }
      }
    };

    bindWatcher(entry.realParentDir);
    entry.symlinkMonitor = new SymlinkAncestorMonitor(
      absParentDir,
      entry.realParentDir,
      (nextRealDir) => {
        if (entry.closed) return;
        bindWatcher(nextRealDir);
        if (nextRealDir !== undefined) {
          for (const item of entry.listeners) {
            item.knownExists = existsSync(item.absPath);
            item.onEvent({ type: "reset", path: item.absPath, reason: "symlink-retargeted" });
          }
        }
      },
    );
    return entry;
  }

  private scheduleParentDirClose(entry: ParentDirWatcherEntry): void {
    if (entry.closeTimer !== undefined) return;
    entry.closeTimer = setTimeout(() => {
      entry.closeTimer = undefined;
      if (entry.listeners.size === 0) {
        this.closeParentDirEntry(entry);
      }
    }, this.closeGraceMs);
    entry.closeTimer.unref();
  }

  private closeParentDirEntry(entry: ParentDirWatcherEntry): void {
    if (entry.closed) return;
    entry.closed = true;
    if (entry.closeTimer !== undefined) {
      clearTimeout(entry.closeTimer);
      entry.closeTimer = undefined;
    }
    if (this.parentDirEntries.get(entry.absParentDir) === entry) {
      this.parentDirEntries.delete(entry.absParentDir);
    }
    entry.symlinkMonitor?.dispose();
    entry.symlinkMonitor = undefined;
    try {
      entry.watcher?.close();
    } catch {}
    entry.watcher = undefined;
  }

  private attachRecursive(
    absRoot: string,
    exclude: readonly string[] | undefined,
    onEvent: (event: NodeWatchEvent) => void,
  ): () => void {
    const key = `${absRoot}\0${excludeCacheKey(exclude)}`;
    let entry = this.recursiveEntries.get(key);
    let retryTimer: ReturnType<typeof setInterval> | undefined;
    let unsubscribed = false;

    const bindListener = (targetEntry: RecursiveWatcherEntry) => {
      if (targetEntry.closeTimer !== undefined) {
        clearTimeout(targetEntry.closeTimer);
        targetEntry.closeTimer = undefined;
      }
      targetEntry.listeners.add(onEvent);
    };

    if (entry) {
      bindListener(entry);
    } else if (existsSync(absRoot)) {
      entry = this.createRecursiveEntry(key, absRoot, exclude);
      this.recursiveEntries.set(key, entry);
      bindListener(entry);
    } else {
      retryTimer = setInterval(() => {
        if (unsubscribed || this.disposed || !existsSync(absRoot)) return;
        clearInterval(retryTimer);
        retryTimer = undefined;
        entry = this.recursiveEntries.get(key);
        if (!entry) {
          entry = this.createRecursiveEntry(key, absRoot, exclude);
          this.recursiveEntries.set(key, entry);
        }
        bindListener(entry);
        onEvent({ type: "reset", path: absRoot, reason: "root-appeared" });
      }, 250);
      retryTimer.unref();
    }

    return () => {
      unsubscribed = true;
      if (retryTimer !== undefined) {
        clearInterval(retryTimer);
        retryTimer = undefined;
      }
      if (!entry) return;
      entry.listeners.delete(onEvent);
      if (entry.listeners.size === 0 && !entry.closed) {
        this.scheduleRecursiveClose(entry);
      }
    };
  }

  private createRecursiveEntry(
    key: string,
    absRoot: string,
    exclude: readonly string[] | undefined,
  ): RecursiveWatcherEntry {
    const excludeRules = compileExcludeRules(exclude);
    const entry: RecursiveWatcherEntry = {
      key,
      absRoot,
      excludeRules,
      listeners: new Set(),
      realRoot: tryRealpathSync(absRoot),
      watcher: undefined,
      symlinkMonitor: undefined,
      closeTimer: undefined,
      knownFiles: new Set(),
      knownDirs: new Set(),
      closed: false,
    };

    const seedKnownEntries = (realRoot: string) => {
      entry.knownFiles.clear();
      entry.knownDirs.clear();
      try {
        for (const dirent of readdirSync(realRoot, { withFileTypes: true })) {
          const isDir = dirent.isDirectory();
          if (isRelativePathExcluded(dirent.name, isDir, entry.excludeRules)) continue;
          if (isDir) entry.knownDirs.add(dirent.name);
          else if (dirent.isFile()) entry.knownFiles.add(dirent.name);
        }
      } catch {}
    };

    const broadcast = (event: NodeWatchEvent) => {
      for (const listener of entry.listeners) {
        listener(event);
      }
    };

    const bindWatcher = (realRoot: string | undefined) => {
      if (entry.watcher) {
        try {
          entry.watcher.close();
        } catch {}
        entry.watcher = undefined;
      }
      entry.realRoot = realRoot;
      if (entry.closed || !realRoot) return;
      seedKnownEntries(realRoot);

      let observation = Promise.resolve();
      try {
        const w = watch(realRoot, { recursive: true }, (eventType, rawFilename) => {
          if (entry.closed) return;
          if (!rawFilename) {
            broadcast({ type: "overflow", path: absRoot, reason: "missing-filename" });
            return;
          }
          const relativePath = String(rawFilename).split(path.sep).join("/");
          if (!relativePath) return;
          if (isRelativePathExcluded(relativePath, false, entry.excludeRules)) {
            return;
          }

          observation = observation
            .then(async () => {
              if (entry.closed || entry.realRoot !== realRoot) return;
              const fullRealPath = path.join(realRoot, relativePath);
              const logicalPath = path.join(absRoot, relativePath);
              try {
                const stat = await fs.lstat(fullRealPath, { bigint: true });
                if (entry.closed || entry.realRoot !== realRoot) return;
                const isDir = stat.isDirectory();
                if (isRelativePathExcluded(relativePath, isDir, entry.excludeRules)) return;
                if (isDir) {
                  entry.knownFiles.delete(relativePath);
                  if (!entry.knownDirs.has(relativePath)) {
                    entry.knownDirs.add(relativePath);
                    broadcast({ type: "addDir", path: logicalPath });
                  }
                } else if (stat.isFile()) {
                  entry.knownDirs.delete(relativePath);
                  const version = formatStatVersion(this.getInstanceId(), stat);
                  if (eventType === "change" || entry.knownFiles.has(relativePath)) {
                    entry.knownFiles.add(relativePath);
                    broadcast({ type: "change", path: logicalPath, version });
                  } else {
                    entry.knownFiles.add(relativePath);
                    broadcast({ type: "add", path: logicalPath, version });
                  }
                } else if (stat.isSymbolicLink()) {
                  const targetStat = await fs.stat(fullRealPath, { bigint: true }).catch(() => undefined);
                  if (entry.closed || entry.realRoot !== realRoot) return;
                  if (targetStat?.isDirectory()) {
                    entry.knownFiles.delete(relativePath);
                    if (!entry.knownDirs.has(relativePath)) {
                      entry.knownDirs.add(relativePath);
                      broadcast({ type: "addDir", path: logicalPath });
                    }
                  } else if (targetStat?.isFile()) {
                    entry.knownDirs.delete(relativePath);
                    const wasKnown = entry.knownFiles.has(relativePath);
                    entry.knownFiles.add(relativePath);
                    broadcast({
                      type: wasKnown ? "change" : "add",
                      path: logicalPath,
                      version: formatStatVersion(this.getInstanceId(), targetStat),
                    });
                  }
                }
              } catch {
                if (entry.closed || entry.realRoot !== realRoot) return;
                if (entry.knownDirs.delete(relativePath)) {
                  broadcast({ type: "unlinkDir", path: logicalPath });
                } else {
                  entry.knownFiles.delete(relativePath);
                  broadcast({ type: "unlink", path: logicalPath });
                }
              }
            })
            .catch(() => {});
        });
        w.on("error", (err) => {
          if (entry.closed) return;
          const code = (err as NodeJS.ErrnoException).code;
          broadcast({
            type: code === "ENOSPC" ? "overflow" : "reset",
            path: absRoot,
            reason: err.message,
          });
        });
        entry.watcher = w;
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        broadcast({ type: "reset", path: absRoot, reason });
      }
    };

    bindWatcher(entry.realRoot);
    entry.symlinkMonitor = new SymlinkAncestorMonitor(absRoot, entry.realRoot, (nextRealRoot) => {
      if (entry.closed) return;
      bindWatcher(nextRealRoot);
      if (nextRealRoot !== undefined) {
        broadcast({ type: "reset", path: absRoot, reason: "symlink-retargeted" });
      }
    });
    return entry;
  }

  private scheduleRecursiveClose(entry: RecursiveWatcherEntry): void {
    if (entry.closeTimer !== undefined) return;
    entry.closeTimer = setTimeout(() => {
      entry.closeTimer = undefined;
      if (entry.listeners.size === 0) {
        this.closeRecursiveEntry(entry);
      }
    }, this.closeGraceMs);
    entry.closeTimer.unref();
  }

  private closeRecursiveEntry(entry: RecursiveWatcherEntry): void {
    if (entry.closed) return;
    entry.closed = true;
    if (entry.closeTimer !== undefined) {
      clearTimeout(entry.closeTimer);
      entry.closeTimer = undefined;
    }
    if (this.recursiveEntries.get(entry.key) === entry) {
      this.recursiveEntries.delete(entry.key);
    }
    entry.symlinkMonitor?.dispose();
    entry.symlinkMonitor = undefined;
    try {
      entry.watcher?.close();
    } catch {}
    entry.watcher = undefined;
  }
}
