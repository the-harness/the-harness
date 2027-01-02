import { defineSetup, inject } from "@harness/di";
import {
  FsError,
  FsInvalidPathError,
  FsService,
  FsUnsupportedError,
  OsFsPath,
  type FsDirEntry,
  type FsProvider,
  type FsWatchEvent,
} from "@harness/fs";
import { HarnessIdentityService } from "@harness/harness-identity";
import type { HarnessId } from "@harness/harness-identity/types";
import { NodeFsError } from "./errors.ts";
import { nodeGlob, nodeGrep } from "./search.ts";
import { NodeFsService } from "./service.ts";
import { nodeFsErrorToFsError, type NodeFsErrorContext } from "./translate.ts";

export { useNodeFsHandlers } from "./node-handlers.ts";

export interface LocalOsFsProviderOptions {
  /** Override owning HarnessId (defaults to injected HarnessIdentityService.id). */
  readonly harnessId?: HarnessId;
}

function translateNodeError(error: unknown, context: NodeFsErrorContext): never {
  if (error instanceof NodeFsError) {
    throw nodeFsErrorToFsError(error, context);
  }
  throw error;
}

export const useLocalOsFsProvider = defineSetup((options: LocalOsFsProviderOptions = {}) => {
  const fs = inject(FsService);
  const nodeFs = inject(NodeFsService);
  const identity = options.harnessId === undefined ? inject(HarnessIdentityService) : undefined;
  const osFsPathSchema = OsFsPath.schema();
  const getSelfId = (): HarnessId => options.harnessId ?? identity!.id;

  const toOsPath = (nativePath: string): OsFsPath =>
    OsFsPath.create({
      harnessId: getSelfId(),
      path: nativePath,
    });

  const assertLocalOsPath = (path: OsFsPath): OsFsPath => {
    const selfId = getSelfId();
    const parsed = osFsPathSchema.safeParse(path);
    if (!parsed.success) {
      throw new FsError(FsInvalidPathError.create({ path }), parsed.error.message);
    }
    if (path.harnessId !== selfId) {
      throw new FsError(
        FsInvalidPathError.create({ path }),
        `Path belongs to harness '${path.harnessId}', expected '${selfId}'`,
      );
    }
    if (path.executorId !== undefined) {
      throw new FsError(
        FsUnsupportedError.create({ path }),
        "LocalOsFsProvider cannot serve remote executor paths",
      );
    }
    const hostIsWin32 = process.platform === "win32";
    const pathIsWin32 = !path.path.startsWith("/");
    if (hostIsWin32 !== pathIsWin32) {
      throw new FsError(
        FsInvalidPathError.create({ path }),
        `Path syntax does not match local host platform '${hostIsWin32 ? "win32" : "posix"}': ${path.path}`,
      );
    }
    return path;
  };

  const provider: FsProvider<OsFsPath> = {
    type: OsFsPath,
    match: (path) => path.harnessId === getSelfId() && path.executorId === undefined,

    capabilities(path) {
      assertLocalOsPath(path);
      return { read: true, write: true, watch: true, listDir: true };
    },

    async stat(path, signal) {
      assertLocalOsPath(path);
      try {
        return await nodeFs.stat(path.path, signal);
      } catch (error) {
        translateNodeError(error, { path });
      }
    },

    async read(path, readOptions, signal) {
      assertLocalOsPath(path);
      try {
        return await nodeFs.read(path.path, readOptions, signal);
      } catch (error) {
        translateNodeError(error, { path });
      }
    },

    async write(path, bytes, writeOptions, signal) {
      assertLocalOsPath(path);
      try {
        return await nodeFs.write(path.path, bytes, writeOptions, signal);
      } catch (error) {
        translateNodeError(error, { path });
      }
    },

    async readStream(path, signal) {
      assertLocalOsPath(path);
      try {
        return await nodeFs.readStream(path.path, signal);
      } catch (error) {
        translateNodeError(error, { path });
      }
    },

    async writeStream(path, stream, signal) {
      assertLocalOsPath(path);
      try {
        return await nodeFs.writeStream(path.path, stream, signal);
      } catch (error) {
        translateNodeError(error, { path });
      }
    },

    async readDir(path, dirOptions, signal) {
      assertLocalOsPath(path);
      try {
        const result = await nodeFs.readDir(path.path, dirOptions, signal);
        const entries: FsDirEntry<OsFsPath>[] = result.entries.map((entry) => ({
          path: toOsPath(entry.path),
          name: entry.name,
          type: entry.type,
          ...(entry.size !== undefined ? { size: entry.size } : {}),
          ...(entry.mtimeMs !== undefined ? { mtimeMs: entry.mtimeMs } : {}),
        }));
        return { entries, truncated: result.truncated };
      } catch (error) {
        translateNodeError(error, { path });
      }
    },

    async mkdir(path, signal) {
      assertLocalOsPath(path);
      try {
        await nodeFs.mkdir(path.path, signal);
      } catch (error) {
        translateNodeError(error, { path });
      }
    },

    async rename(from, to, renameOptions, signal) {
      assertLocalOsPath(from);
      assertLocalOsPath(to);
      try {
        const result = await nodeFs.rename(from.path, to.path, renameOptions, signal);
        return {
          path: toOsPath(result.path),
          ...(result.version !== undefined ? { version: result.version } : {}),
        };
      } catch (error) {
        translateNodeError(error, { from, to });
      }
    },

    async delete(path, deleteOptions, signal) {
      assertLocalOsPath(path);
      try {
        return await nodeFs.delete(path.path, deleteOptions, signal);
      } catch (error) {
        translateNodeError(error, { path });
      }
    },

    async realpath(path, signal) {
      assertLocalOsPath(path);
      try {
        return toOsPath(await nodeFs.realpath(path.path, signal));
      } catch (error) {
        translateNodeError(error, { path });
      }
    },

    async *watch(targets, signal): AsyncIterable<FsWatchEvent<OsFsPath>> {
      if (targets.length === 0) return;
      const nodeTargets = targets.map((target) => {
        const osPath = assertLocalOsPath(target.path as OsFsPath);
        return {
          path: osPath.path,
          recursive: target.recursive,
          exclude: target.exclude,
        };
      });
      try {
        for await (const event of nodeFs.watch(nodeTargets, signal)) {
          switch (event.type) {
            case "reset":
            case "overflow":
              yield {
                type: event.type,
                path: toOsPath(event.path),
                ...(event.reason !== undefined ? { reason: event.reason } : {}),
              };
              break;
            default:
              yield {
                type: event.type,
                path: toOsPath(event.path),
                ...(event.version !== undefined ? { version: event.version } : {}),
              };
              break;
          }
        }
      } catch (error) {
        translateNodeError(error, { path: targets[0]!.path });
      }
    },

    async grep(path, grepOptions, signal) {
      assertLocalOsPath(path);
      try {
        const result = await nodeGrep(path.path, grepOptions, signal);
        return {
          truncated: result.truncated,
          matches: result.matches.map((m) => ({
            ...m,
            path: toOsPath(m.path),
          })),
        };
      } catch (error) {
        translateNodeError(error, { path });
      }
    },

    async glob(path, globOptions, signal) {
      assertLocalOsPath(path);
      try {
        const result = await nodeGlob(path.path, globOptions, signal);
        return {
          truncated: result.truncated,
          entries: result.entries.map((e) => ({
            ...e,
            path: toOsPath(e.path),
          })),
        };
      } catch (error) {
        translateNodeError(error, { path });
      }
    },
  };

  fs.useProvider(provider);
});
