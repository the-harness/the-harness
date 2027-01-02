import {
  type FsCapabilities,
  type FsDirEntry,
  type FsProvider,
  type FsReadOptions,
  type FsReadResult,
  type FsRemoveOptions,
  type FsStat,
  type FsWatchEvent,
  type FsWatchTarget,
  type FsWriteOptions,
  type FsWriteResult,
} from "@harness/fs";
import { watch } from "reactivity";
import { PtcSnippetFsPath } from "./fs-path.ts";
import type { PtcSnippetsService } from "./service.ts";

const SNIPPET_CAPABILITIES: FsCapabilities = {
  read: true,
  write: true,
  watch: true,
  listDir: true,
};

export function createPtcSnippetFsProvider(
  service: PtcSnippetsService,
): FsProvider<PtcSnippetFsPath> {
  return {
    type: PtcSnippetFsPath,
    match: (path) => path.sessionId === service.sessionId,
    capabilities: () => SNIPPET_CAPABILITIES,

    async stat(path: PtcSnippetFsPath): Promise<FsStat> {
      return service.stat(path.path);
    },

    async read(path: PtcSnippetFsPath, options?: FsReadOptions): Promise<FsReadResult> {
      const entry = service.read(path.path);
      const maxBytes = options?.maxBytes;
      const tooLarge = maxBytes !== undefined && entry.bytes.byteLength > maxBytes;
      return {
        bytes: tooLarge ? entry.bytes.subarray(0, maxBytes) : entry.bytes,
        size: entry.bytes.byteLength,
        mtimeMs: entry.mtimeMs,
        version: String(entry.mtimeMs),
        tooLarge,
      };
    },

    async readDir(path: PtcSnippetFsPath) {
      const entries = service.listDir(path.path);
      return {
        entries: entries.map(
          (entry): FsDirEntry<PtcSnippetFsPath> => ({
            path: path.join(entry.name),
            name: entry.name,
            type: entry.type,
            ...(entry.size !== undefined ? { size: entry.size } : {}),
            ...(entry.mtimeMs !== undefined ? { mtimeMs: entry.mtimeMs } : {}),
          }),
        ),
      };
    },

    async write(
      path: PtcSnippetFsPath,
      bytes: Uint8Array,
      options?: FsWriteOptions,
    ): Promise<FsWriteResult> {
      return service.write(path.path, bytes, options);
    },

    async mkdir(path: PtcSnippetFsPath): Promise<void> {
      service.mkdir(path.path);
    },

    async remove(path: PtcSnippetFsPath, options?: FsRemoveOptions): Promise<void> {
      service.remove(path.path, options?.recursive);
    },

    async *watch(
      targets: readonly FsWatchTarget<PtcSnippetFsPath>[],
      signal?: AbortSignal,
    ): AsyncIterable<FsWatchEvent<PtcSnippetFsPath>> {
      if (targets.length === 0 || signal?.aborted) return;
      const queue: FsWatchEvent<PtcSnippetFsPath>[] = [];
      let wake: (() => void) | undefined;
      const notify = () => {
        const fn = wake;
        wake = undefined;
        fn?.();
      };
      const stop = watch(
        () => service.versionNumber,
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
          } else {
            await new Promise<void>((resolve) => {
              wake = resolve;
            });
          }
        }
      } finally {
        stop();
        signal?.removeEventListener("abort", onAbort);
      }
    },
  };
}
