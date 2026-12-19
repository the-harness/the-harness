import { defineSetup, inject, optionalInject } from "@harness/di";
import { HarnessIdentityService } from "@harness/harness-identity";
import type { HarnessId } from "@harness/harness-identity/types";
import { RpcServerService } from "@harness/rpc";
import { StreamServerService } from "@harness/stream";
import type { z } from "zod";
import { FsRpcContract, FsStreamContract } from "./contract.ts";
import { encodeFsStreamError, FsError, FsInvalidPathError, toFsRpcOutcome } from "./errors.ts";
import { assertValidOsFsPath, FsPath, OsFsPath } from "./path.ts";
import { FsService } from "./service.ts";

export type FsOperation =
  | "capabilities"
  | "stat"
  | "read"
  | "write"
  | "readStream"
  | "writeStream"
  | "readDir"
  | "mkdir"
  | "rename"
  | "delete"
  | "watch";

export interface FsHandlersOptions {
  /** Override expected HarnessId (defaults to injected HarnessIdentityService.id). */
  readonly harnessId?: HarnessId;
  /** Optional server-side policy hook executed before each operation. */
  readonly authorize?: (
    op: FsOperation,
    path: FsPath,
    targetPath?: FsPath,
  ) => Promise<void> | void;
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
  const identity =
    options.harnessId === undefined ? optionalInject(HarnessIdentityService) : undefined;
  const getSelfId = (): HarnessId | undefined => options.harnessId ?? identity?.id;

  inject(RpcServerService).useHandlers(FsRpcContract, {
    capabilities: (raw, ctx) =>
      toFsRpcOutcome(async () => {
        const { path } = parseInput(FsRpcContract.endpoints.capabilities.input, raw);
        assertValidServerPath(path, getSelfId());
        await options.authorize?.("capabilities", path);
        return await fs.capabilities(path, ctx.signal);
      }),
    stat: (raw, ctx) =>
      toFsRpcOutcome(async () => {
        const { path } = parseInput(FsRpcContract.endpoints.stat.input, raw);
        assertValidServerPath(path, getSelfId());
        await options.authorize?.("stat", path);
        return await fs.stat(path, ctx.signal);
      }),
    read: (raw, ctx) =>
      toFsRpcOutcome(async () => {
        const { path, maxBytes } = parseInput(FsRpcContract.endpoints.read.input, raw);
        assertValidServerPath(path, getSelfId());
        await options.authorize?.("read", path);
        return await fs.read(path, maxBytes !== undefined ? { maxBytes } : undefined, ctx.signal);
      }),
    readStream: async (raw, ctx) => {
      try {
        const { path } = parseInput(FsRpcContract.endpoints.readStream.input, raw);
        assertValidServerPath(path, getSelfId());
        await options.authorize?.("readStream", path);
        return await fs.readStream(path, ctx.signal);
      } catch (error) {
        throw encodeFsStreamError(error);
      }
    },
    readDir: (raw, ctx) =>
      toFsRpcOutcome(async () => {
        const { path, maxEntries } = parseInput(FsRpcContract.endpoints.readDir.input, raw);
        assertValidServerPath(path, getSelfId());
        await options.authorize?.("readDir", path);
        return await fs.readDir(
          path,
          maxEntries !== undefined ? { maxEntries } : undefined,
          ctx.signal,
        );
      }),
    write: (raw, ctx) =>
      toFsRpcOutcome(async () => {
        const { path, bytes, expectedVersion, create, overwrite } = parseInput(
          FsRpcContract.endpoints.write.input,
          raw,
        );
        assertValidServerPath(path, getSelfId());
        await options.authorize?.("write", path);
        return await fs.write(path, bytes, { expectedVersion, create, overwrite }, ctx.signal);
      }),
    writeStream: (raw, ctx) =>
      toFsRpcOutcome(async () => {
        const { path } = parseInput(FsRpcContract.endpoints.writeStream.input, raw);
        assertValidServerPath(path, getSelfId());
        await options.authorize?.("writeStream", path);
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
        await options.authorize?.("mkdir", path);
        await fs.mkdir(path, ctx.signal);
        return null;
      }),
    rename: (raw, ctx) =>
      toFsRpcOutcome(async () => {
        const { from, to, expectedVersion } = parseInput(FsRpcContract.endpoints.rename.input, raw);
        assertValidServerPath(from, getSelfId());
        assertValidServerPath(to, getSelfId());
        await options.authorize?.("rename", from, to);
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
        await options.authorize?.("delete", path);
        return await fs.delete(
          path,
          recursive !== undefined ? { recursive } : undefined,
          ctx.signal,
        );
      }),
  });

  inject(StreamServerService).useHandlers(FsStreamContract, {
    async *watch(raw, ctx) {
      try {
        const { targets } = parseInput(FsStreamContract.endpoints.watch.input, raw);
        const selfId = getSelfId();
        for (const target of targets) {
          assertValidServerPath(target.path, selfId);
          await options.authorize?.("watch", target.path);
        }
        yield* fs.watch(targets, ctx.signal);
      } catch (error) {
        throw encodeFsStreamError(error);
      }
    },
  });
});
