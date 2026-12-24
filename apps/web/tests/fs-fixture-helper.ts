import {
  FsError,
  FsPath,
  FsRpcContract,
  FsService,
  FsStreamContract,
  FsUnsupportedError,
  OsFsPath,
  unwrapFsRpcOutcome,
  type FsCapabilities,
  type FsProvider,
} from "@harness/fs";
import { HarnessIdentityRpcContract } from "@harness/harness-identity/contract";
import type { HarnessId } from "@harness/harness-identity/types";
import { RpcClientService } from "@harness/rpc";
import { StreamClientService } from "@harness/stream";
import { effectScope } from "vue";
import type { Scope } from "@harness/di";
import type { EditorDocument, UiEditorService } from "@harness/ui-editor";

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8");
const DEFAULT_FIXTURE_CAPABILITIES: FsCapabilities = Object.freeze({
  read: true,
  write: true,
  watch: true,
  listDir: true,
});

export interface MockLegacyFileHandlers {
  readFile(relativePath: string, fullPath: string): Promise<{
    readonly content: string;
    readonly mtimeMs?: number;
    readonly size?: number;
    readonly version?: string;
    readonly binary?: boolean;
    readonly tooLarge?: boolean;
  }>;
  writeFile?(
    relativePath: string,
    content: string,
    expectedVersion?: string,
    fullPath?: string,
  ): Promise<{ readonly mtimeMs: number; readonly size: number; readonly version?: string }>;
  checkWritable?(relativePath: string, fullPath: string): Promise<void>;
  renamePath?(
    oldPath: string,
    newPath: string,
    expectedVersion?: string,
  ): Promise<{ readonly path?: string; readonly version?: string }>;
}

export function createMockEditorDocument(
  path: string,
  overrides: Partial<Omit<EditorDocument, "path" | "key" | "displayPath">> = {},
): EditorDocument {
  const osPath = OsFsPath.create({
    harnessId: "local" as HarnessId,
    path,
  });
  return {
    id: overrides.id ?? 1,
    key: osPath.key,
    path: osPath,
    name: overrides.name ?? osPath.basename,
    displayPath: osPath.display,
    capabilities: overrides.capabilities ?? DEFAULT_FIXTURE_CAPABILITIES,
    language: overrides.language ?? "plaintext",
    content: overrides.content ?? "",
    savedContent: overrides.savedContent ?? overrides.content ?? "",
    mtimeMs: overrides.mtimeMs ?? 1,
    version: overrides.version,
    size: overrides.size ?? (overrides.content ?? "").length,
    loading: overrides.loading ?? false,
    binary: overrides.binary ?? false,
    tooLarge: overrides.tooLarge ?? false,
    offline: overrides.offline ?? false,
    externalDeleted: overrides.externalDeleted ?? false,
    externalChanged: overrides.externalChanged ?? false,
    error: overrides.error,
    errorReason: overrides.errorReason,
  };
}

export function createMockFsService(
  rootOrRoots: string | readonly string[],
  handlers: MockLegacyFileHandlers,
): FsService {
  const roots = (typeof rootOrRoots === "string" ? [rootOrRoots] : rootOrRoots)
    .map((r) => r.replace(/\/+$/, ""))
    .sort((a, b) => b.length - a.length);

  const toRelative = (fullPath: string): string => {
    for (const root of roots) {
      if (fullPath === root) return "";
      if (fullPath.startsWith(`${root}/`)) return fullPath.slice(root.length + 1);
    }
    return fullPath.replace(/^\/+/, "");
  };

  const fsService = new FsService();
  const provider: FsProvider<OsFsPath> = {
    type: OsFsPath,
    capabilities: () => ({
      read: true,
      write: true,
      watch: false,
      listDir: true,
    }),
    stat: async (path) => {
      const res = await handlers.readFile(toRelative(path.path), path.path);
      if (handlers.checkWritable) {
        await handlers.checkWritable(toRelative(path.path), path.path);
      }
      return {
        type: "file",
        size: res.size ?? res.content.length,
        mtimeMs: res.mtimeMs ?? 1,
        version: res.version,
        writable: true,
      };
    },
    read: async (path) => {
      const res = await handlers.readFile(toRelative(path.path), path.path);
      const bytes = res.binary ? new Uint8Array([0]) : encoder.encode(res.content);
      return {
        bytes: res.tooLarge ? new Uint8Array(0) : bytes,
        size: res.size ?? bytes.byteLength,
        mtimeMs: res.mtimeMs ?? 1,
        version: res.version,
        tooLarge: Boolean(res.tooLarge),
      };
    },
    write: async (path, bytes, options) => {
      if (!handlers.writeFile) {
        throw new FsError(
          FsUnsupportedError.create({ path }),
          "write not supported in mock fixture",
        );
      }
      const res = await handlers.writeFile(
        toRelative(path.path),
        decoder.decode(bytes),
        options?.expectedVersion,
        path.path,
      );
      return {
        size: res.size,
        mtimeMs: res.mtimeMs,
        version: res.version,
      };
    },
    rename: async (from, to, options) => {
      if (!handlers.renamePath) {
        throw new FsError(
          FsUnsupportedError.create({ path: from }),
          "rename not supported in mock fixture",
        );
      }
      const res = await handlers.renamePath(from.path, to.path, options?.expectedVersion);
      return { path: to, version: res.version };
    },
  };
  effectScope(true).run(() => {
    fsService.useProvider(provider);
  });
  return fsService;
}

/**
 * Registers a direct RPC/Stream FsProvider on a standalone fixture Scope that uses
 * WebTransportClient directly without UiGatewayService.
 */
export function wireDirectRpcFsFixture(scope: Scope, _editor?: UiEditorService): Promise<HarnessId> {
  const fsService = scope.get(FsService);
  let resolvedId: HarnessId | undefined;
  let idPromise: Promise<HarnessId> | undefined;

  const ensureHarnessId = (rpc: ReturnType<RpcClientService["use"]>): Promise<HarnessId> => {
    if (resolvedId) return Promise.resolve(resolvedId);
    idPromise ??= (rpc as unknown as { get(input: undefined): Promise<{ harnessId: string }> })
      .get(undefined)
      .then(({ harnessId }) => {
        resolvedId = harnessId as HarnessId;
        return resolvedId;
      });
    return idPromise;
  };

  let initPromise: Promise<HarnessId> = Promise.resolve("local" as HarnessId);

  scope.setup(() => {
    const rpcClient = scope.get(RpcClientService);
    const streamClient = scope.get(StreamClientService);
    const identityRpc = rpcClient.use(HarnessIdentityRpcContract);
    const fsRpc = rpcClient.use(FsRpcContract);
    const fsStream = streamClient.use(FsStreamContract);

    initPromise = ensureHarnessId(identityRpc as never);

    const stamp = async <P extends FsPath>(path: P): Promise<P> => {
      const id = await ensureHarnessId(identityRpc as never);
      if (path instanceof OsFsPath && path.harnessId !== id) {
        return OsFsPath.create({
          harnessId: id,
          executorId: path.executorId,
          path: path.path,
        }) as unknown as P;
      }
      return path;
    };

    fsService.useProvider({
      type: FsPath,
      capabilities: async (path, signal) => {
        const target = await stamp(path);
        return unwrapFsRpcOutcome(await fsRpc.capabilities({ path: target }, signal));
      },
      stat: async (path, signal) => {
        const target = await stamp(path);
        return unwrapFsRpcOutcome(await fsRpc.stat({ path: target }, signal));
      },
      read: async (path, options, signal) => {
        const target = await stamp(path);
        return unwrapFsRpcOutcome(
          await fsRpc.read(
            { path: target, ...(options?.maxBytes !== undefined ? { maxBytes: options.maxBytes } : {}) },
            signal,
          ),
        );
      },
      write: async (path, bytes, options, signal) => {
        const target = await stamp(path);
        return unwrapFsRpcOutcome(
          await fsRpc.write(
            {
              path: target,
              bytes,
              ...(options?.expectedVersion !== undefined ? { expectedVersion: options.expectedVersion } : {}),
              ...(options?.create !== undefined ? { create: options.create } : {}),
              ...(options?.overwrite !== undefined ? { overwrite: options.overwrite } : {}),
            },
            signal,
          ),
        );
      },
      mkdir: async (path, signal) => {
        const target = await stamp(path);
        unwrapFsRpcOutcome(await fsRpc.mkdir({ path: target }, signal));
      },
      rename: async (from, to, options, signal) => {
        const [fromTarget, toTarget] = await Promise.all([stamp(from), stamp(to)]);
        return unwrapFsRpcOutcome(
          await fsRpc.rename(
            {
              from: fromTarget,
              to: toTarget,
              ...(options?.expectedVersion !== undefined ? { expectedVersion: options.expectedVersion } : {}),
            },
            signal,
          ),
        );
      },
      delete: async (path, options, signal) => {
        const target = await stamp(path);
        return unwrapFsRpcOutcome(
          await fsRpc.delete(
            { path: target, ...(options?.recursive !== undefined ? { recursive: options.recursive } : {}) },
            signal,
          ),
        );
      },
      async *watch(targets, signal) {
        const stamped = await Promise.all(
          targets.map(async (t) => ({ ...t, path: await stamp(t.path) })),
        );
        for await (const event of fsStream.watch({ targets: stamped }, signal)) {
          yield event;
        }
      },
    });
  });

  return initPromise;
}
