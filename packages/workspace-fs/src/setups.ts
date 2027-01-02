import {
  AccessPolicyService,
  AllAccessCapabilities,
  useAccessGuard,
  useRequestAccess,
  type AccessResource,
} from "@harness/access";
import { defineSetup, inject, optionalInject } from "@harness/di";
import {
  FsCrossTargetError,
  FsError,
  FsInvalidPathError,
  FsOfflineError,
  FsService,
  FsUnsupportedError,
  OsFsPath,
  toFsRpcOutcome,
  type FsExecutorId,
} from "@harness/fs";
import { FsAccessResource, FsReadCapability, useFsPathAccess } from "@harness/fs/access";
import {
  NodeFsError,
  nodeFsErrorToFsError,
  unwrapNodeFsRpcOutcome,
} from "@harness/fs-node";
import { HarnessIdentityService } from "@harness/harness-identity";
import type { HarnessId } from "@harness/harness-identity/types";
import { RpcServerService, type RpcClient } from "@harness/rpc";
import { SessionDigestStore } from "@harness/session-digest";
import { SessionCreateCapability, SessionReadCapability } from "@harness/session-manager/access";
import { StateSyncServerService } from "@harness/state-sync";
import { ServerTransport } from "@harness/transport";
import { ExtensibleVariants } from "@harness/variants";
import { WorkspaceCatalog, workspaceFolders } from "@harness/workspace-catalog";
import { WorkspaceAccessResource } from "@harness/workspace-catalog/access";
import { watch } from "reactivity";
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
  if (message.startsWith("is not registered") || message.includes("is not registered")) {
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

export const useWorkspaceAccessHooks = defineSetup(() => {
  const policy = inject(AccessPolicyService);
  const workspaces = inject(WorkspaceCatalog);
  const fs = inject(FsService);
  const identity = optionalInject(HarnessIdentityService);
  const transport = optionalInject(ServerTransport);
  const realFolders = new Map<string, OsFsPath>();

  watch(
    () => {
      const activeKeys = new Set<string>();
      for (const ws of workspaces.items) {
        for (const folder of workspaceFolders(ws)) {
          activeKeys.add(folder.key);
        }
      }
      return activeKeys;
    },
    (activeKeys) => {
      for (const key of realFolders.keys()) {
        if (!activeKeys.has(key)) {
          realFolders.delete(key);
        }
      }
    },
    { flush: "sync" },
  );

  transport?.hooks.dispatch.use(async (req, next) => {
    if (
      req.route.startsWith("rpc:fs.") ||
      req.route.startsWith("stream:fs.") ||
      req.route.startsWith("rpc:workspaceBrowse.")
    ) {
      const access = policy.forRequest(req.meta);
      if (!access.can(AllAccessCapabilities.create())) {
        for (const ws of workspaces.items) {
          if (
            !access.can(
              FsReadCapability.create(),
              WorkspaceAccessResource.create({ workspaceId: ws.id }),
            )
          ) {
            continue;
          }
          for (const folder of workspaceFolders(ws)) {
            if (identity && folder.harnessId !== identity.id) continue;
            if (realFolders.has(folder.key)) continue;
            if (folder.executorId !== undefined) {
              const caps = await fs.capabilities(folder, req.signal).catch(() => undefined);
              if (!caps?.read) continue;
            }
            const real = await fs.realpath(folder, req.signal).catch(() => undefined);
            if (real instanceof OsFsPath) {
              realFolders.set(folder.key, real);
            }
          }
        }
      }
    }
    return await next(req);
  });

  policy.hooks.parents.use((resource, next) => {
    const base = next();
    if (
      !(resource instanceof FsAccessResource) ||
      ExtensibleVariants.isFallback(resource) ||
      !(resource.path instanceof OsFsPath)
    ) {
      return base;
    }
    const targetPath = resource.path;
    const extra: AccessResource[] = [];
    for (const ws of workspaces.items) {
      if (
        workspaceFolders(ws).some(
          (folder) => folder.equals(targetPath) || realFolders.get(folder.key)?.equals(targetPath),
        )
      ) {
        extra.push(WorkspaceAccessResource.create({ workspaceId: ws.id }));
      }
    }
    return extra.length > 0 ? [...base, ...extra] : base;
  });
});

export const useWorkspaceStateSyncHandlers = defineSetup(() => {
  const workspaces = inject(WorkspaceCatalog);
  const requestAccess = useRequestAccess();
  useAccessGuard(WorkspaceStateSyncContract.endpoints.items.readRoute, () => true);
  inject(StateSyncServerService).useHandlers(WorkspaceStateSyncContract, {
    items: ({ meta }) => {
      const access = requestAccess(meta);
      if (access.can(AllAccessCapabilities.create())) {
        return workspaces.host;
      }
      return workspaces.items.filter((ws) => {
        const res = WorkspaceAccessResource.create({ workspaceId: ws.id });
        return (
          access.can(FsReadCapability.create(), res) ||
          access.can(SessionReadCapability.create(), res) ||
          access.can(SessionCreateCapability.create(), res)
        );
      });
    },
  });
});

export const useWorkspaceBrowseRpcHandlers = defineSetup(
  (options: WorkspaceBrowseRpcHandlersOptions = {}) => {
    const browse = inject(WorkspaceBrowseService);
    const digestStore = optionalInject(SessionDigestStore);
    const identity = options.harnessId === undefined ? inject(HarnessIdentityService) : undefined;
    const assertPathAccess = useFsPathAccess();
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

    useAccessGuard(
      [
        WorkspaceBrowseRpcContract.endpoints.readDir.route,
        WorkspaceBrowseRpcContract.endpoints.searchFiles.route,
      ],
      () => true,
    );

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
          const readCap = FsReadCapability.create();
          await assertPathAccess(ctx.meta, readCap, root, { signal: ctx.signal });
          if (!dir.equals(root)) {
            await assertPathAccess(ctx.meta, readCap, dir, { signal: ctx.signal });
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
          await assertPathAccess(ctx.meta, FsReadCapability.create(), root, {
            signal: ctx.signal,
          });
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
