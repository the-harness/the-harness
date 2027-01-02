import {
  FsError,
  FsInvalidPathError,
  FsNotFoundError,
  type FsCapabilities,
  type FsDirEntry,
  type FsProvider,
  type FsReadOptions,
  type FsReadResult,
  type FsStat,
  type FsWatchEvent,
  type FsWatchTarget,
} from "@harness/fs";
import { watch } from "reactivity";
import { SkillFsPath } from "./fs-path.ts";

export interface SkillFsSource {
  listNames(): readonly string[];
  getFiles(name: string): ReadonlyMap<string, Uint8Array> | undefined;
}

const READONLY_CAPABILITIES: FsCapabilities = { read: true, write: false, watch: true, listDir: true };

function hasChild(files: ReadonlyMap<string, Uint8Array>, prefix: string): boolean {
  const dirPrefix = `${prefix}/`;
  for (const key of files.keys()) {
    if (key.startsWith(dirPrefix)) return true;
  }
  return false;
}

function getSkillFiles(source: SkillFsSource, path: SkillFsPath): ReadonlyMap<string, Uint8Array> {
  const files = source.getFiles(path.skill);
  if (!files) throw new FsError(FsNotFoundError.create({ path }), `Skill not found: ${path.display}`);
  return files;
}

export function createSkillFsProvider(source: SkillFsSource, scope?: string): FsProvider<SkillFsPath> {
  return {
    type: SkillFsPath,
    match: (path) => path.scope === scope,
    capabilities: () => READONLY_CAPABILITIES,

    async stat(path: SkillFsPath): Promise<FsStat> {
      if (path.skill === "") return { type: "directory", size: 0, mtimeMs: 0, writable: false };
      const files = getSkillFiles(source, path);
      if (path.path === "" || hasChild(files, path.path)) {
        return { type: "directory", size: 0, mtimeMs: 0, writable: false };
      }
      const bytes = files.get(path.path);
      if (bytes !== undefined) return { type: "file", size: bytes.byteLength, mtimeMs: 0, writable: false };
      throw new FsError(FsNotFoundError.create({ path }), `Skill file not found: ${path.display}`);
    },

    async read(path: SkillFsPath, options?: FsReadOptions): Promise<FsReadResult> {
      if (path.skill === "" || path.path === "") {
        throw new FsError(FsInvalidPathError.create({ path }), `Cannot read directory: ${path.display}`);
      }
      const files = getSkillFiles(source, path);
      if (hasChild(files, path.path)) {
        throw new FsError(FsInvalidPathError.create({ path }), `Cannot read directory: ${path.display}`);
      }
      const raw = files.get(path.path);
      if (raw === undefined) {
        throw new FsError(FsNotFoundError.create({ path }), `Skill file not found: ${path.display}`);
      }
      const maxBytes = options?.maxBytes;
      const tooLarge = maxBytes !== undefined && raw.byteLength > maxBytes;
      return { bytes: tooLarge ? raw.subarray(0, maxBytes) : raw, size: raw.byteLength, mtimeMs: 0, tooLarge };
    },

    async readDir(path: SkillFsPath) {
      if (path.skill === "") {
        const names = [...source.listNames()].sort();
        return {
          entries: names.map((name): FsDirEntry<SkillFsPath> => ({
            path: SkillFsPath.create({
              skill: name,
              path: "",
              harnessId: path.harnessId,
              ...(path.scope !== undefined ? { scope: path.scope } : {}),
            }),
            name,
            type: "directory",
          })),
        };
      }
      const files = getSkillFiles(source, path);
      if (path.path !== "" && files.has(path.path)) {
        throw new FsError(FsInvalidPathError.create({ path }), `Cannot read file as dir: ${path.display}`);
      }
      const prefix = path.path === "" ? "" : `${path.path}/`;
      const seen = new Map<string, FsDirEntry<SkillFsPath>>();
      for (const [key, bytes] of files) {
        if (!key.startsWith(prefix)) continue;
        const rest = key.slice(prefix.length);
        if (rest === "") continue;
        const slash = rest.indexOf("/");
        if (slash < 0) {
          seen.set(rest, { path: path.join(rest), name: rest, type: "file", size: bytes.byteLength, mtimeMs: 0 });
        } else {
          const dir = rest.slice(0, slash);
          if (!seen.has(dir)) seen.set(dir, { path: path.join(dir), name: dir, type: "directory" });
        }
      }
      if (path.path !== "" && seen.size === 0) {
        throw new FsError(FsNotFoundError.create({ path }), `Skill directory not found: ${path.display}`);
      }
      return { entries: [...seen.values()].sort((a, b) => a.name.localeCompare(b.name)) };
    },

    async *watch(targets: readonly FsWatchTarget<SkillFsPath>[], signal?: AbortSignal): AsyncIterable<FsWatchEvent<SkillFsPath>> {
      if (targets.length === 0 || signal?.aborted) return;
      const queue: FsWatchEvent<SkillFsPath>[] = [];
      let wake: (() => void) | undefined;
      const notify = () => {
        const fn = wake;
        wake = undefined;
        fn?.();
      };
      const stop = watch(
        () => source.listNames().map((name) => `${name}:${source.getFiles(name)?.size ?? 0}`),
        () => {
          for (const target of targets) {
            queue.push({ type: "reset", path: target.path });
          }
          notify();
        },
      );
      const onAbort = () => notify();
      signal?.addEventListener("abort", onAbort, { once: true });
      try {
        while (!signal?.aborted) {
          if (queue.length > 0) {
            yield queue.shift()!;
            continue;
          }
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
        }
      } finally {
        stop();
        signal?.removeEventListener("abort", onAbort);
      }
    },
  };
}
