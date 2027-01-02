import {
  AccessDeniedError,
  AccessPolicyService,
  AllAccessCapabilities,
  useAccessGuard,
  useRequestAccess,
} from "@harness/access";
import { defineSetup, inject, optionalInject } from "@harness/di";
import { HarnessIdentityService } from "@harness/harness-identity";
import type { HarnessId } from "@harness/harness-identity/types";
import { RpcServerService } from "@harness/rpc";
import { StreamServerService } from "@harness/stream";
import { TransportMeta } from "@harness/transport";
import { effectScope, watch } from "reactivity";
import type { z } from "zod";
import { FsReadCapability, FsWriteCapability } from "./access.ts";
import { FsRpcContract, FsStreamContract } from "./contract.ts";
import { encodeFsStreamError, FsError, FsInvalidPathError, toFsRpcOutcome } from "./errors.ts";
import { assertValidOsFsPath, FsPath, OsFsPath } from "./path.ts";
import { assertFsPathAccess, canPhysicalFsPath } from "./physical-access.ts";
import { FsService } from "./service.ts";

export interface FsHandlersOptions {
  /** Override expected HarnessId (defaults to injected HarnessIdentityService.id). */
  readonly harnessId?: HarnessId;
}

function parseInput<T extends z.ZodTypeAny>(schema: T, raw: unknown): z.infer<T> {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new FsError(FsInvalidPathError.create(), parsed.error.message);
  }
  return parsed.data;
}

function assertValidServerPath(path: FsPath, expectedHarnessId: HarnessId | undefined): void {
  if (!(path instanceof FsPath)) {
    throw new FsError(FsInvalidPathError.create(), "Expected an FsPath instance");
  }
  if (path instanceof OsFsPath) {
    assertValidOsFsPath(path);
  }
  if (expectedHarnessId !== undefined) {
    const targetHarnessId = path.harnessId;
    if (targetHarnessId !== undefined && targetHarnessId !== expectedHarnessId) {
      throw new FsError(
        FsInvalidPathError.create({ path }),
        `Path belongs to harness '${targetHarnessId}', expected '${expectedHarnessId}'`,
      );
    }
  }
}

export const useFsHandlers = defineSetup((options: FsHandlersOptions = {}) => {
  const fs = inject(FsService);
  const policy = optionalInject(AccessPolicyService);
  const requestAccess = useRequestAccess();
  const realAnchorCache = new Map<string, OsFsPath>();
  const identity =
    options.harnessId === undefined ? optionalInject(HarnessIdentityService) : undefined;
  const getSelfId = (): HarnessId | undefined => options.harnessId ?? identity?.id;

  const {
    capabilities,
    stat,
    read,
    readStream,
    readDir,
    write,
    writeStream,
    mkdir,
    rename,
    delete: deleteEntry,
    grep,
    glob,
  } = FsRpcContract.endpoints;
  useAccessGuard(
    [
      capabilities.route,
      stat.route,
      read.route,
      readStream.route,
      readDir.route,
      write.route,
      writeStream.route,
      mkdir.route,
      rename.route,
      deleteEntry.route,
      grep.route,
      glob.route,
      FsStreamContract.endpoints.watch.route,
    ],
    () => true,
  );

  inject(RpcServerService).useHandlers(FsRpcContract, {
    capabilities: (raw, ctx) =>
      toFsRpcOutcome(async () => {
        const { path } = parseInput(FsRpcContract.endpoints.capabilities.input, raw);
        assertValidServerPath(path, getSelfId());
        const access = requestAccess(ctx.meta);
        const physical = await assertFsPathAccess(
          fs,
          access,
          FsReadCapability.create(),
          path,
          { signal: ctx.signal, realAnchorCache },
        );
        const caps = await fs.capabilities(path, ctx.signal);
        if (!caps.write || access.can(AllAccessCapabilities.create())) return caps;
        const writable = canPhysicalFsPath(
          access,
          FsWriteCapability.create(),
          physical,
          realAnchorCache,
        );
        return writable ? caps : { ...caps, write: false };
      }),
    stat: (raw, ctx) =>
      toFsRpcOutcome(async () => {
        const { path } = parseInput(FsRpcContract.endpoints.stat.input, raw);
        assertValidServerPath(path, getSelfId());
        const access = requestAccess(ctx.meta);
        const physical = await assertFsPathAccess(
          fs,
          access,
          FsReadCapability.create(),
          path,
          { signal: ctx.signal, realAnchorCache },
        );
        const statResult = await fs.stat(path, ctx.signal);
        if (statResult.writable === false || access.can(AllAccessCapabilities.create())) {
          return statResult;
        }
        const writable = canPhysicalFsPath(
          access,
          FsWriteCapability.create(),
          physical,
          realAnchorCache,
        );
        return { ...statResult, writable };
      }),
    read: (raw, ctx) =>
      toFsRpcOutcome(async () => {
        const { path, maxBytes } = parseInput(FsRpcContract.endpoints.read.input, raw);
        assertValidServerPath(path, getSelfId());
        await assertFsPathAccess(fs, requestAccess(ctx.meta), FsReadCapability.create(), path, {
          signal: ctx.signal,
          realAnchorCache,
        });
        return await fs.read(path, maxBytes !== undefined ? { maxBytes } : undefined, ctx.signal);
      }),
    readStream: async (raw, ctx) => {
      try {
        const { path } = parseInput(FsRpcContract.endpoints.readStream.input, raw);
        assertValidServerPath(path, getSelfId());
        await assertFsPathAccess(fs, requestAccess(ctx.meta), FsReadCapability.create(), path, {
          signal: ctx.signal,
          realAnchorCache,
        });
        return await fs.readStream(path, ctx.signal);
      } catch (error) {
        throw encodeFsStreamError(error);
      }
    },
    readDir: (raw, ctx) =>
      toFsRpcOutcome(async () => {
        const { path, maxEntries } = parseInput(FsRpcContract.endpoints.readDir.input, raw);
        assertValidServerPath(path, getSelfId());
        await assertFsPathAccess(fs, requestAccess(ctx.meta), FsReadCapability.create(), path, {
          signal: ctx.signal,
          realAnchorCache,
        });
        return await fs.readDir(
          path,
          maxEntries !== undefined ? { maxEntries } : undefined,
          ctx.signal,
        );
      }),
    grep: (raw, ctx) =>
      toFsRpcOutcome(async () => {
        const { path, options: grepOptions } = parseInput(FsRpcContract.endpoints.grep.input, raw);
        assertValidServerPath(path, getSelfId());
        await assertFsPathAccess(fs, requestAccess(ctx.meta), FsReadCapability.create(), path, {
          signal: ctx.signal,
          realAnchorCache,
        });
        return await fs.grep(path, grepOptions, ctx.signal);
      }),
    glob: (raw, ctx) =>
      toFsRpcOutcome(async () => {
        const { path, options: globOptions } = parseInput(FsRpcContract.endpoints.glob.input, raw);
        assertValidServerPath(path, getSelfId());
        await assertFsPathAccess(fs, requestAccess(ctx.meta), FsReadCapability.create(), path, {
          signal: ctx.signal,
          realAnchorCache,
        });
        return await fs.glob(path, globOptions, ctx.signal);
      }),
    write: (raw, ctx) =>
      toFsRpcOutcome(async () => {
        const { path, bytes, expectedVersion, create, overwrite } = parseInput(
          FsRpcContract.endpoints.write.input,
          raw,
        );
        assertValidServerPath(path, getSelfId());
        await assertFsPathAccess(fs, requestAccess(ctx.meta), FsWriteCapability.create(), path, {
          signal: ctx.signal,
          realAnchorCache,
        });
        return await fs.write(path, bytes, { expectedVersion, create, overwrite }, ctx.signal);
      }),
    writeStream: (raw, ctx) =>
      toFsRpcOutcome(async () => {
        const { path } = parseInput(FsRpcContract.endpoints.writeStream.input, raw);
        assertValidServerPath(path, getSelfId());
        await assertFsPathAccess(fs, requestAccess(ctx.meta), FsWriteCapability.create(), path, {
          signal: ctx.signal,
          realAnchorCache,
        });
        if (!ctx.binaryInput) {
          throw new FsError(
            FsInvalidPathError.create({ path }),
            "Missing binary input stream for writeStream",
          );
        }
        return await fs.writeStream(path, ctx.binaryInput, ctx.signal);
      }),
    mkdir: (raw, ctx) =>
      toFsRpcOutcome(async () => {
        const { path } = parseInput(FsRpcContract.endpoints.mkdir.input, raw);
        assertValidServerPath(path, getSelfId());
        await assertFsPathAccess(fs, requestAccess(ctx.meta), FsWriteCapability.create(), path, {
          signal: ctx.signal,
          realAnchorCache,
        });
        await fs.mkdir(path, ctx.signal);
        return null;
      }),
    rename: (raw, ctx) =>
      toFsRpcOutcome(async () => {
        const { from, to, expectedVersion } = parseInput(FsRpcContract.endpoints.rename.input, raw);
        assertValidServerPath(from, getSelfId());
        assertValidServerPath(to, getSelfId());
        const access = requestAccess(ctx.meta);
        const writeCap = FsWriteCapability.create();
        await assertFsPathAccess(fs, access, writeCap, from, {
          entryMutation: true,
          signal: ctx.signal,
          realAnchorCache,
        });
        await assertFsPathAccess(fs, access, writeCap, to, {
          entryMutation: true,
          signal: ctx.signal,
          realAnchorCache,
        });
        return await fs.rename(
          from,
          to,
          expectedVersion !== undefined ? { expectedVersion } : undefined,
          ctx.signal,
        );
      }),
    delete: (raw, ctx) =>
      toFsRpcOutcome(async () => {
        const { path, recursive } = parseInput(FsRpcContract.endpoints.delete.input, raw);
        assertValidServerPath(path, getSelfId());
        await assertFsPathAccess(fs, requestAccess(ctx.meta), FsWriteCapability.create(), path, {
          entryMutation: true,
          signal: ctx.signal,
          realAnchorCache,
        });
        return await fs.delete(
          path,
          recursive !== undefined ? { recursive } : undefined,
          ctx.signal,
        );
      }),
  });

  inject(StreamServerService).useHandlers(FsStreamContract, {
    async *watch(raw, ctx) {
      const watchAc = new AbortController();
      const onCallerAbort = () => watchAc.abort(ctx.signal?.reason);
      if (ctx.signal?.aborted) onCallerAbort();
      else ctx.signal?.addEventListener("abort", onCallerAbort, { once: true });
      const watchScope = policy ? effectScope(true) : undefined;
      try {
        const { targets } = parseInput(FsStreamContract.endpoints.watch.input, raw);
        const selfId = getSelfId();
        const initialAccess = requestAccess(ctx.meta);
        for (const target of targets) {
          assertValidServerPath(target.path, selfId);
          await assertFsPathAccess(
            fs,
            initialAccess,
            FsReadCapability.create(),
            target.path,
            { signal: watchAc.signal, realAnchorCache },
          );
        }
        if (watchScope) {
          watchScope.run(() => {
            watch(
              () => [...TransportMeta.entries(ctx.meta)],
              () => {
                void (async () => {
                  try {
                    const currentAccess = requestAccess(ctx.meta);
                    for (const t of targets) {
                      if (watchAc.signal.aborted) return;
                      await assertFsPathAccess(
                        fs,
                        currentAccess,
                        FsReadCapability.create(),
                        t.path,
                        { signal: watchAc.signal, realAnchorCache },
                      );
                    }
                  } catch (err) {
                    if (!watchAc.signal.aborted) {
                      watchAc.abort(
                        AccessDeniedError.is(err)
                          ? err
                          : new AccessDeniedError("watch access revoked"),
                      );
                    }
                  }
                })();
              },
              { flush: "sync" },
            );
          });
        }
        for await (const event of fs.watch(targets, watchAc.signal)) {
          watchAc.signal.throwIfAborted();
          const eventAccess = requestAccess(ctx.meta);
          if (!eventAccess.can(AllAccessCapabilities.create())) {
            try {
              await assertFsPathAccess(
                fs,
                eventAccess,
                FsReadCapability.create(),
                event.path,
                { signal: watchAc.signal, realAnchorCache },
              );
            } catch (err) {
              if (watchAc.signal.aborted) throw watchAc.signal.reason ?? err;
              continue;
            }
          }
          yield event;
        }
        watchAc.signal.throwIfAborted();
      } catch (error) {
        if (ctx.signal?.aborted && !AccessDeniedError.is(error)) throw error;
        throw encodeFsStreamError(error);
      } finally {
        watchScope?.stop();
        ctx.signal?.removeEventListener("abort", onCallerAbort);
      }
    },
  });
});
