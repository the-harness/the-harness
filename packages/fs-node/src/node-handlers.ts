import { defineSetup, inject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { StreamServerService } from "@harness/stream";
import type { z } from "zod";
import { NodeFsRpcContract, NodeFsStreamContract } from "./contract.ts";
import { encodeNodeFsStreamError, NodeFsError, toNodeFsRpcOutcome } from "./errors.ts";
import { nodeGlob, nodeGrep } from "./search.ts";
import { NodeFsService } from "./service.ts";

function parseInput<T extends z.ZodTypeAny>(schema: T, raw: unknown): z.infer<T> {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new NodeFsError({ kind: "invalid-path", message: parsed.error.message });
  }
  return parsed.data;
}

export const useNodeFsHandlers = defineSetup(() => {
  const nodeFs = inject(NodeFsService);

  inject(RpcServerService).useHandlers(NodeFsRpcContract, {
    info: () =>
      toNodeFsRpcOutcome(async () => ({
        fsInstanceId: await nodeFs.ensureInstanceId(),
      })),
    stat: (raw, ctx) =>
      toNodeFsRpcOutcome(async () => {
        const { path } = parseInput(NodeFsRpcContract.endpoints.stat.input, raw);
        return await nodeFs.stat(path, ctx.signal);
      }),
    read: (raw, ctx) =>
      toNodeFsRpcOutcome(async () => {
        const { path, maxBytes } = parseInput(NodeFsRpcContract.endpoints.read.input, raw);
        return await nodeFs.read(
          path,
          maxBytes !== undefined ? { maxBytes } : undefined,
          ctx.signal,
        );
      }),
    readStream: async (raw, ctx) => {
      try {
        const { path } = parseInput(NodeFsRpcContract.endpoints.readStream.input, raw);
        return await nodeFs.readStream(path, ctx.signal);
      } catch (error) {
        throw encodeNodeFsStreamError(error);
      }
    },
    readDir: (raw, ctx) =>
      toNodeFsRpcOutcome(async () => {
        const { path, maxEntries } = parseInput(NodeFsRpcContract.endpoints.readDir.input, raw);
        return await nodeFs.readDir(
          path,
          maxEntries !== undefined ? { maxEntries } : undefined,
          ctx.signal,
        );
      }),
    write: (raw, ctx) =>
      toNodeFsRpcOutcome(async () => {
        const { path, bytes, expectedVersion, create, overwrite } = parseInput(
          NodeFsRpcContract.endpoints.write.input,
          raw,
        );
        return await nodeFs.write(path, bytes, { expectedVersion, create, overwrite }, ctx.signal);
      }),
    writeStream: (raw, ctx) =>
      toNodeFsRpcOutcome(async () => {
        const { path } = parseInput(NodeFsRpcContract.endpoints.writeStream.input, raw);
        if (!ctx.binaryInput) {
          throw new NodeFsError({
            kind: "invalid-path",
            message: "Missing binary input stream for writeStream",
          });
        }
        return await nodeFs.writeStream(path, ctx.binaryInput, ctx.signal);
      }),
    mkdir: (raw, ctx) =>
      toNodeFsRpcOutcome(async () => {
        const { path } = parseInput(NodeFsRpcContract.endpoints.mkdir.input, raw);
        await nodeFs.mkdir(path, ctx.signal);
        return null;
      }),
    rename: (raw, ctx) =>
      toNodeFsRpcOutcome(async () => {
        const { from, to, expectedVersion } = parseInput(
          NodeFsRpcContract.endpoints.rename.input,
          raw,
        );
        return await nodeFs.rename(
          from,
          to,
          expectedVersion !== undefined ? { expectedVersion } : undefined,
          ctx.signal,
        );
      }),
    delete: (raw, ctx) =>
      toNodeFsRpcOutcome(async () => {
        const { path, recursive } = parseInput(NodeFsRpcContract.endpoints.delete.input, raw);
        return await nodeFs.delete(
          path,
          recursive !== undefined ? { recursive } : undefined,
          ctx.signal,
        );
      }),
    realpath: (raw, ctx) =>
      toNodeFsRpcOutcome(async () => {
        const { path } = parseInput(NodeFsRpcContract.endpoints.realpath.input, raw);
        return await nodeFs.realpath(path, ctx.signal);
      }),
    grep: (raw, ctx) =>
      toNodeFsRpcOutcome(async () => {
        const { path, options } = parseInput(NodeFsRpcContract.endpoints.grep.input, raw);
        return await nodeGrep(path, options, ctx.signal);
      }),
    glob: (raw, ctx) =>
      toNodeFsRpcOutcome(async () => {
        const { path, options } = parseInput(NodeFsRpcContract.endpoints.glob.input, raw);
        return await nodeGlob(path, options, ctx.signal);
      }),
  });

  inject(StreamServerService).useHandlers(NodeFsStreamContract, {
    async *watch(raw, ctx) {
      try {
        const { targets } = parseInput(NodeFsStreamContract.endpoints.watch.input, raw);
        yield* nodeFs.watch(targets, ctx.signal);
      } catch (error) {
        throw encodeNodeFsStreamError(error);
      }
    },
  });
});
