import { defineSetup, inject } from "@harness/di";
import {
  FsCrossTargetError,
  FsError,
  FsInvalidPathError,
  FsOfflineError,
  FsService,
  FsUnsupportedError,
  OsFsPath,
  type FsCapabilities,
  type FsExecutorId,
  type FsPath,
  type FsProvider,
  type FsWatchEvent,
  type FsWatchTarget,
} from "@harness/fs";
import {
  decodeNodeFsStreamError,
  NodeFsError,
  nodeFsErrorToFsError,
  NodeFsRpcContract,
  NodeFsStreamContract,
  unwrapNodeFsRpcOutcome,
  type NodeFsErrorContext,
} from "@harness/fs-node";
import { HarnessIdentityService } from "@harness/harness-identity";
import type { HarnessId } from "@harness/harness-identity/types";
import type { RemotePackageDescriptor } from "@harness/remote-package/types";
import type { RpcClient } from "@harness/rpc";
import type { StreamClient } from "@harness/stream";
import { ExecutorManager, type ExecutorState, type RemoteExecutorId } from "./index.ts";

export const FS_EXECUTOR_MODULE: RemotePackageDescriptor = {
  id: "@harness/fs-node/executor",
  revision: "v1",
};

const OFFLINE_CAPABILITIES: FsCapabilities = { read: false, write: false, watch: false, listDir: false };
const FULL_CAPABILITIES: FsCapabilities = { read: true, write: true, watch: true, listDir: true };

export interface ExecutorOsFsProviderOptions {
  /** Override owning HarnessId (defaults to injected HarnessIdentityService.id). */
  readonly harnessId?: HarnessId;
}

function isUnsupportedRouteError(message: string): boolean {
  return (
    message.startsWith("Unknown call route:") ||
    message.startsWith("Unknown stream route:") ||
    message.startsWith("Unknown remote package:")
  );
}

async function* mergeStreams<T>(
  openers: readonly ((signal: AbortSignal) => AsyncIterable<T>)[],
  signal?: AbortSignal,
): AsyncIterable<T> {
  const merged = new AbortController();
  const queue: T[] = [];
  let failure: { readonly error: unknown } | undefined;
  let active = openers.length;
  let wake: (() => void) | undefined;
  const notify = () => {
    wake?.();
    wake = undefined;
  };
  const onAbort = () => {
    merged.abort(signal?.reason);
    notify();
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  const tasks = openers.map(async (open) => {
    try {
      for await (const item of open(merged.signal)) {
        queue.push(item);
        notify();
      }
    } catch (error) {
      if (!merged.signal.aborted && !failure) {
        failure = { error };
        merged.abort(error);
      }
    } finally {
      active -= 1;
      notify();
    }
  });

  try {
    while (queue.length > 0 || active > 0 || failure) {
      if (queue.length > 0) yield queue.shift()!;
      else if (failure) throw failure.error;
      else if (signal?.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError");
      else await new Promise<void>((resolve) => { wake = resolve; });
    }
    if (signal?.aborted) throw signal.reason ?? new DOMException("Aborted", "AbortError");
  } finally {
    signal?.removeEventListener("abort", onAbort);
    merged.abort();
    await Promise.allSettled(tasks);
  }
}

export const useExecutorOsFsProvider = defineSetup((options: ExecutorOsFsProviderOptions = {}) => {
  const fs = inject(FsService);
  const executorManager = inject(ExecutorManager);
  const identity = options.harnessId === undefined ? inject(HarnessIdentityService) : undefined;
  const osFsPathSchema = OsFsPath.schema();
  const getSelfId = (): HarnessId => options.harnessId ?? identity!.id;

  const toOsPath = (executorId: RemoteExecutorId, nativePath: string): OsFsPath =>
    OsFsPath.create({ harnessId: getSelfId(), executorId: executorId as FsExecutorId, path: nativePath });

  const assertExecutorOsPath = (path: OsFsPath): RemoteExecutorId => {
    const parsed = osFsPathSchema.safeParse(path);
    if (!parsed.success) throw new FsError(FsInvalidPathError.create({ path }), parsed.error.message);
    const selfId = getSelfId();
    if (path.harnessId !== selfId) {
      throw new FsError(
        FsInvalidPathError.create({ path }),
        `Path belongs to harness '${path.harnessId}', expected '${selfId}'`,
      );
    }
    if (path.executorId === undefined) {
      throw new FsError(
        FsUnsupportedError.create({ path }),
        "ExecutorOsFsProvider only serves remote executor paths",
      );
    }
    return path.executorId as RemoteExecutorId;
  };

  const assertRegistered = (executorId: RemoteExecutorId, path: FsPath): ExecutorState => {
    const state = executorManager.executors.get(executorId);
    if (!state) {
      throw new FsError(FsOfflineError.create({ path, notFound: true }), `Executor '${executorId}' not found`);
    }
    return state;
  };

  function classifyRpcError(
    error: unknown,
    executorId: RemoteExecutorId,
    context: NodeFsErrorContext,
    signal?: AbortSignal,
    loading = false,
  ): never {
    if (signal?.aborted) throw error;
    if (error instanceof FsError) throw error;
    if (error instanceof NodeFsError) throw nodeFsErrorToFsError(error, context);
    const decodedNode = decodeNodeFsStreamError(error);
    if (decodedNode) throw nodeFsErrorToFsError(decodedNode, context);

    const path: FsPath = context.from !== undefined ? (context.path ?? context.from) : context.path;
    const state = executorManager.executors.get(executorId);
    if (!state) {
      throw new FsError(FsOfflineError.create({ path, notFound: true }), `Executor '${executorId}' not found`, {
        cause: error,
      });
    }
    const message = error instanceof Error ? error.message : String(error);
    if (state.status === "connected" && (loading || isUnsupportedRouteError(message))) {
      throw new FsError(
        FsUnsupportedError.create({ path }),
        `Executor '${executorId}' does not support filesystem operations: ${message}`,
        { cause: error },
      );
    }
    throw new FsError(FsOfflineError.create({ path }), `Executor '${executorId}' is offline: ${message}`, {
      cause: error,
    });
  }

  const withRpc = async <T>(
    path: OsFsPath,
    signal: AbortSignal | undefined,
    fn: (client: RpcClient<typeof NodeFsRpcContract>, executorId: RemoteExecutorId) => Promise<T>,
    context: NodeFsErrorContext = { path },
  ): Promise<T> => {
    const executorId = assertExecutorOsPath(path);
    assertRegistered(executorId, path);
    signal?.throwIfAborted();
    let client: RpcClient<typeof NodeFsRpcContract>;
    try {
      client = await executorManager.getRpcClient(executorId, NodeFsRpcContract, FS_EXECUTOR_MODULE);
    } catch (error) {
      classifyRpcError(error, executorId, context, signal, true);
    }
    signal?.throwIfAborted();
    try {
      return await fn(client, executorId);
    } catch (error) {
      classifyRpcError(error, executorId, context, signal);
    }
  };

  async function* watchSingleExecutor(
    executorId: RemoteExecutorId,
    firstPath: OsFsPath,
    targets: readonly FsWatchTarget<OsFsPath>[],
    signal?: AbortSignal,
  ): AsyncIterable<FsWatchEvent<OsFsPath>> {
    signal?.throwIfAborted();
    let stream: StreamClient<typeof NodeFsStreamContract>;
    try {
      stream = await executorManager.getStreamClient(executorId, NodeFsStreamContract, FS_EXECUTOR_MODULE);
    } catch (error) {
      classifyRpcError(error, executorId, { path: firstPath }, signal, true);
    }
    const nodeTargets = targets.map(({ path, recursive, exclude }) => ({ path: path.path, recursive, exclude }));
    try {
      for await (const event of stream.watch({ targets: nodeTargets }, signal)) {
        yield { ...event, path: toOsPath(executorId, event.path) };
      }
    } catch (error) {
      classifyRpcError(error, executorId, { path: firstPath }, signal);
    }
  }

  const provider: FsProvider<OsFsPath> = {
    type: OsFsPath,
    match: (path) => path.harnessId === getSelfId() && path.executorId !== undefined,

    async capabilities(path, signal) {
      const executorId = assertExecutorOsPath(path);
      const state = assertRegistered(executorId, path);
      // Never trigger an implicit connection inside capabilities().
      if (state.status !== "connected") return OFFLINE_CAPABILITIES;
      signal?.throwIfAborted();
      try {
        await executorManager.load(executorId, FS_EXECUTOR_MODULE);
        return executorManager.executors.get(executorId)?.status === "connected"
          ? FULL_CAPABILITIES
          : OFFLINE_CAPABILITIES;
      } catch (error) {
        if (signal?.aborted) throw error;
        assertRegistered(executorId, path);
        return OFFLINE_CAPABILITIES;
      }
    },

    stat: (path, signal) =>
      withRpc(path, signal, async (client) => unwrapNodeFsRpcOutcome(await client.stat({ path: path.path }, signal))),

    read: (path, readOptions, signal) =>
      withRpc(path, signal, async (client) =>
        unwrapNodeFsRpcOutcome(await client.read({ path: path.path, ...readOptions }, signal)),
      ),

    readStream: (path, signal) =>
      withRpc(path, signal, (client) => client.readStream({ path: path.path }, signal)),

    write: (path, bytes, writeOptions, signal) =>
      withRpc(path, signal, async (client) =>
        unwrapNodeFsRpcOutcome(await client.write({ path: path.path, bytes, ...writeOptions }, signal)),
      ),

    writeStream: (path, stream, signal) =>
      withRpc(path, signal, async (client) =>
        unwrapNodeFsRpcOutcome(await client.writeStream({ path: path.path }, stream, signal)),
      ),

    readDir: (path, dirOptions, signal) =>
      withRpc(path, signal, async (client, executorId) => {
        const result = unwrapNodeFsRpcOutcome(await client.readDir({ path: path.path, ...dirOptions }, signal));
        return {
          entries: result.entries.map((entry) => ({ ...entry, path: toOsPath(executorId, entry.path) })),
          truncated: result.truncated,
        };
      }),

    mkdir: (path, signal) =>
      withRpc(path, signal, async (client) => {
        unwrapNodeFsRpcOutcome(await client.mkdir({ path: path.path }, signal));
      }),

    async rename(from, to, renameOptions, signal) {
      const fromExec = assertExecutorOsPath(from);
      const toExec = assertExecutorOsPath(to);
      if (fromExec !== toExec) {
        throw new FsError(
          FsCrossTargetError.create({ from, to }),
          `Cannot rename across different executors: '${fromExec}' -> '${toExec}'`,
        );
      }
      return withRpc(
        from,
        signal,
        async (client, executorId) => {
          const result = unwrapNodeFsRpcOutcome(
            await client.rename({ from: from.path, to: to.path, ...renameOptions }, signal),
          );
          return { ...result, path: toOsPath(executorId, result.path) };
        },
        { from, to },
      );
    },

    delete: (path, deleteOptions, signal) =>
      withRpc(path, signal, async (client) =>
        unwrapNodeFsRpcOutcome(await client.delete({ path: path.path, ...deleteOptions }, signal)),
      ),

    realpath: (path, signal) =>
      withRpc(path, signal, async (client, executorId) =>
        toOsPath(executorId, unwrapNodeFsRpcOutcome(await client.realpath({ path: path.path }, signal))),
      ),

    async *watch(targets, signal): AsyncIterable<FsWatchEvent<OsFsPath>> {
      if (targets.length === 0) return;
      signal?.throwIfAborted();

      const byExecutor = new Map<
        RemoteExecutorId,
        { readonly firstPath: OsFsPath; readonly targets: FsWatchTarget<OsFsPath>[] }
      >();
      for (const target of targets) {
        const executorId = assertExecutorOsPath(target.path);
        assertRegistered(executorId, target.path);
        const group = byExecutor.get(executorId) ?? { firstPath: target.path, targets: [] };
        group.targets.push(target);
        byExecutor.set(executorId, group);
      }

      if (byExecutor.size === 1) {
        const [[executorId, group]] = byExecutor;
        yield* watchSingleExecutor(executorId, group.firstPath, group.targets, signal);
        return;
      }

      yield* mergeStreams(
        Array.from(byExecutor, ([executorId, group]) => (s: AbortSignal) =>
          watchSingleExecutor(executorId, group.firstPath, group.targets, s),
        ),
        signal,
      );
    },

    grep: (path, grepOptions, signal) =>
      withRpc(path, signal, async (client, executorId) => {
        const result = unwrapNodeFsRpcOutcome(
          await client.grep({ path: path.path, options: grepOptions }, signal),
        );
        return {
          truncated: result.truncated,
          matches: result.matches.map((m) => ({
            ...m,
            path: toOsPath(executorId, m.path),
          })),
        };
      }),

    glob: (path, globOptions, signal) =>
      withRpc(path, signal, async (client, executorId) => {
        const result = unwrapNodeFsRpcOutcome(
          await client.glob({ path: path.path, options: globOptions }, signal),
        );
        return {
          truncated: result.truncated,
          entries: result.entries.map((e) => ({
            ...e,
            path: toOsPath(executorId, e.path),
          })),
        };
      }),
  };

  fs.useProvider(provider);
});
