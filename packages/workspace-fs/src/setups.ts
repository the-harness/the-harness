import { defineSetup, inject, optionalInject } from "@harness/di";
import {
  FsCrossTargetError,
  FsError,
  FsInvalidPathError,
  FsOfflineError,
  FsUnsupportedError,
  OsFsPath,
  toFsRpcOutcome,
  type FsExecutorId,
} from "@harness/fs";
import {
  NodeFsError,
  nodeFsErrorToFsError,
  unwrapNodeFsRpcOutcome,
} from "@harness/fs-node";
import { HarnessIdentityService } from "@harness/harness-identity";
import type { HarnessId } from "@harness/harness-identity/types";
import { RpcServerService, type RpcClient } from "@harness/rpc";
import { SessionDigestStore } from "@harness/session-digest";
import { StateSyncServerService } from "@harness/state-sync";
import { WorkspaceCatalog } from "@harness/workspace-catalog";
import { WorkspaceStateSyncContract } from "./contract.ts";
import {
  createNodeFilePickerDirectory,
  listNodeFilePickerDirectory,
  resolveNodeFilePickerSavePath,
  stampFilePickerListing,
  stampFilePickerPath,
} from "./file-picker.ts";
import { FilePickerRpcContract, NodeFilePickerRpcContract } from "./file-picker-contract.ts";
import { NodeWorkspaceBrowseRpcContract } from "./node-rpc.ts";
import { WorkspaceBrowseService } from "./node-services.ts";
import { WorkspaceBrowseRpcContract, workspaceRootsField } from "./rpc.ts";

export interface WorkspaceBrowseRpcHandlersOptions {
  /** Override owning HarnessId (defaults to injected HarnessIdentityService.id). */
  readonly harnessId?: HarnessId;
  /** Resolve persistent RPC client for a remote executor hosting @harness/workspace-fs/executor. */
  readonly getRemoteClient?: (
    executorId: FsExecutorId,
  ) => Promise<RpcClient<typeof NodeWorkspaceBrowseRpcContract>>;
}

export interface FilePickerHandlersOptions {
  /** Override owning HarnessId (defaults to injected HarnessIdentityService.id). */
  readonly harnessId?: HarnessId;
  /** Resolve persistent RPC client for a remote executor hosting @harness/workspace-fs/executor. */
  readonly getRemoteClient?: (
    executorId: FsExecutorId,
  ) => Promise<RpcClient<typeof NodeFilePickerRpcContract>>;
}

function isUnsupportedRemoteError(message: string): boolean {
  return message.startsWith("Unknown call route:") || message.startsWith("Unknown remote package:");
}

function classifyRemoteBrowseError(
  error: unknown,
  executorId: FsExecutorId,
  path: OsFsPath,
  signal?: AbortSignal,
): never {
  if (signal?.aborted) throw error;
  if (error instanceof FsError) throw error;
  if (error instanceof NodeFsError) {
    throw nodeFsErrorToFsError(error, { path });
  }
  const message = error instanceof Error ? error.message : String(error);
  if (message.includes("is not registered")) {
    throw new FsError(FsOfflineError.create({ path, notFound: true }), message, { cause: error });
  }
  if (isUnsupportedRemoteError(message)) {
    throw new FsError(
      FsUnsupportedError.create({ path }),
      `Executor '${executorId}' does not support workspace browse: ${message}`,
      { cause: error },
    );
  }
  throw new FsError(
    FsOfflineError.create({ path }),
    `Executor '${executorId}' is offline: ${message}`,
    { cause: error },
  );
}

export const useWorkspaceStateSyncHandlers = defineSetup(() => {
  const workspaces = inject(WorkspaceCatalog);
  inject(StateSyncServerService).useHandlers(WorkspaceStateSyncContract, {
    items: () => workspaces.host,
  });
});

export const useWorkspaceBrowseRpcHandlers = defineSetup(
  (options: WorkspaceBrowseRpcHandlersOptions = {}) => {
    const browse = inject(WorkspaceBrowseService);
    const digestStore = optionalInject(SessionDigestStore);
    const identity = options.harnessId === undefined ? inject(HarnessIdentityService) : undefined;
    const osFsPathSchema = OsFsPath.schema();
    const getSelfId = (): HarnessId => options.harnessId ?? identity!.id;

    const assertValidOsPath = (path: OsFsPath): void => {
      const parsed = osFsPathSchema.safeParse(path);
      if (!parsed.success) {
        throw new FsError(FsInvalidPathError.create({ path }), parsed.error.message);
      }
    };

    const assertOwnedRoot = (root: OsFsPath): HarnessId => {
      assertValidOsPath(root);
      const selfId = getSelfId();
      if (root.harnessId !== selfId) {
        throw new FsError(
          FsInvalidPathError.create({ path: root }),
          `Path belongs to harness '${root.harnessId}', expected '${selfId}'`,
        );
      }
      return selfId;
    };

    const getRemoteBrowse = async (
      executorId: FsExecutorId,
      path: OsFsPath,
      signal?: AbortSignal,
    ): Promise<RpcClient<typeof NodeWorkspaceBrowseRpcContract>> => {
      if (!options.getRemoteClient) {
        throw new FsError(
          FsUnsupportedError.create({ path }),
          "Remote executor browsing is not configured",
        );
      }
      try {
        const client = await options.getRemoteClient(executorId);
        signal?.throwIfAborted();
        return client;
      } catch (error) {
        classifyRemoteBrowseError(error, executorId, path, signal);
      }
    };

    inject(RpcServerService).useHandlers(WorkspaceBrowseRpcContract, {
      readDir: ({ root, dir, showIgnored }, ctx) =>
        toFsRpcOutcome(async () => {
          const selfId = assertOwnedRoot(root);
          assertValidOsPath(dir);
          if (dir.harnessId !== root.harnessId || dir.executorId !== root.executorId) {
            throw new FsError(
              FsCrossTargetError.create({ from: root, to: dir }),
              "Directory target does not match workspace root",
            );
          }
          if (!dir.isWithin(root)) {
            throw new FsError(
              FsInvalidPathError.create({ path: dir }),
              `Directory escapes workspace root: ${dir.path}`,
            );
          }
          if (root.executorId === undefined) {
            let result;
            try {
              result = await browse.readDir(root.path, dir.path, showIgnored);
            } catch (error) {
              if (error instanceof NodeFsError) throw nodeFsErrorToFsError(error, { path: dir });
              throw error;
            }
            return {
              entries: result.entries.map((entry) => ({
                ...entry,
                path: OsFsPath.create({
                  harnessId: selfId,
                  path: entry.path,
                }),
              })),
              truncated: result.truncated,
            };
          }
          const executorId = root.executorId;
          const client = await getRemoteBrowse(executorId, dir, ctx.signal);
          try {
            const outcome = await client.readDir(
              { root: root.path, dir: dir.path, showIgnored },
              ctx.signal,
            );
            const result = unwrapNodeFsRpcOutcome(outcome);
            return {
              entries: result.entries.map((entry) => ({
                ...entry,
                path: OsFsPath.create({
                  harnessId: selfId,
                  executorId,
                  path: entry.path,
                }),
              })),
              truncated: result.truncated,
            };
          } catch (error) {
            classifyRemoteBrowseError(error, executorId, dir, ctx.signal);
          }
        }),

      searchFiles: ({ root, query }, ctx) =>
        toFsRpcOutcome(async () => {
          const selfId = assertOwnedRoot(root);
          if (root.executorId === undefined) {
            let result;
            try {
              result = await browse.searchFiles(root.path, query, ctx.signal);
            } catch (error) {
              if (error instanceof NodeFsError) throw nodeFsErrorToFsError(error, { path: root });
              throw error;
            }
            return {
              items: result.items.map((item) => ({
                path: OsFsPath.create({
                  harnessId: selfId,
                  path: item.path,
                }),
                relativePath: item.relativePath,
              })),
              truncated: result.truncated,
            };
          }
          const executorId = root.executorId;
          const client = await getRemoteBrowse(executorId, root, ctx.signal);
          try {
            const outcome = await client.searchFiles({ root: root.path, query }, ctx.signal);
            const result = unwrapNodeFsRpcOutcome(outcome);
            return {
              items: result.items.map((item) => ({
                path: OsFsPath.create({
                  harnessId: selfId,
                  executorId,
                  path: item.path,
                }),
                relativePath: item.relativePath,
              })),
              truncated: result.truncated,
            };
          } catch (error) {
            classifyRemoteBrowseError(error, executorId, root, ctx.signal);
          }
        }),

      setSessionRoots: (input) => {
        const { sessionId, roots } =
          WorkspaceBrowseRpcContract.endpoints.setSessionRoots.input.parse(input);
        for (const root of roots) {
          assertOwnedRoot(root);
        }
        digestStore
          ?.get(sessionId as Parameters<SessionDigestStore["get"]>[0])
          .set(workspaceRootsField, roots);
      },
    });
  },
);

export {
  useNodeFilePickerRpcHandlers,
  useNodeWorkspaceBrowseRpcHandlers,
} from "./node-handlers.ts";

export const useFilePickerHandlers = defineSetup((options: FilePickerHandlersOptions = {}) => {
  const identity = options.harnessId === undefined ? inject(HarnessIdentityService) : undefined;
  const getSelfId = (): HarnessId => options.harnessId ?? identity!.id;

  const getRemote = async (executorId: FsExecutorId) => {
    if (!options.getRemoteClient) {
      throw new Error(`Remote file picker is not configured for executor '${executorId}'`);
    }
    return await options.getRemoteClient(executorId);
  };

  inject(RpcServerService).useHandlers(FilePickerRpcContract, {
    list: async ({ executorId, path, includeFiles, includeHidden }, ctx) => {
      const selfId = getSelfId();
      if (executorId !== undefined) {
        const client = await getRemote(executorId);
        const listing = await client.list({ path, includeFiles, includeHidden }, ctx.signal);
        return stampFilePickerListing(listing, selfId, executorId);
      }
      const listing = await listNodeFilePickerDirectory({ path, includeFiles, includeHidden });
      return stampFilePickerListing(listing, selfId);
    },
    createDirectory: async ({ executorId, parentPath, name }, ctx) => {
      const selfId = getSelfId();
      if (executorId !== undefined) {
        const client = await getRemote(executorId);
        const created = await client.createDirectory({ parentPath, name }, ctx.signal);
        return {
          path: stampFilePickerPath(created.path, selfId, executorId),
        };
      }
      const created = await createNodeFilePickerDirectory(parentPath, name);
      return {
        path: stampFilePickerPath(created.path, selfId),
      };
    },
    resolveSavePath: async ({ executorId, directory, name }, ctx) => {
      const selfId = getSelfId();
      if (executorId !== undefined) {
        const client = await getRemote(executorId);
        const resolved = await client.resolveSavePath({ directory, name }, ctx.signal);
        return {
          path: stampFilePickerPath(resolved.path, selfId, executorId),
          exists: resolved.exists,
        };
      }
      const resolved = await resolveNodeFilePickerSavePath(directory, name);
      return {
        path: stampFilePickerPath(resolved.path, selfId),
        exists: resolved.exists,
      };
    },
  });
});
