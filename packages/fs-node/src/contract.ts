import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStreamContract, stream } from "@harness/stream";
import { z } from "zod";
import {
  FsGlobOptionsSchema,
  FsGrepOptionsSchema,
} from "@harness/fs";
import {
  BytesSchema,
  FsEntryTypeSchema,
  FsReadResultSchema,
  FsStatSchema,
  FsWriteResultSchema,
} from "@harness/fs/types";
import { NodeFsRpcOutcomeSchema } from "./errors.ts";

export const NodeDirEntrySchema = z.object({
  path: z.string(),
  name: z.string(),
  type: FsEntryTypeSchema,
  size: z.number().optional(),
  mtimeMs: z.number().optional(),
});

export const NodeReadDirResultSchema = z.object({
  entries: z.array(NodeDirEntrySchema).readonly(),
  truncated: z.boolean(),
});

export const NodeWatchTargetSchema = z.object({
  path: z.string(),
  recursive: z.boolean(),
  exclude: z.array(z.string()).readonly().optional(),
});

export const NodeWatchEventSchema = z.union([
  z.object({
    type: z.enum(["add", "change", "unlink", "addDir", "unlinkDir"]),
    path: z.string(),
    version: z.string().optional(),
  }),
  z.object({
    type: z.enum(["reset", "overflow"]),
    path: z.string(),
    reason: z.string().optional(),
  }),
]);

export const NodeFsRpcContract = defineRpcContract("nodeFs", {
  info: rpc.call(
    z.void(),
    NodeFsRpcOutcomeSchema(
      z.object({
        fsInstanceId: z.string(),
      }),
    ),
    { binaryInput: false, binaryOutput: false } as const,
  ),
  stat: rpc.call(z.object({ path: z.string() }), NodeFsRpcOutcomeSchema(FsStatSchema), {
    binaryInput: false,
    binaryOutput: false,
  } as const),
  read: rpc.call(
    z.object({
      path: z.string(),
      maxBytes: z.number().int().positive().optional(),
    }),
    NodeFsRpcOutcomeSchema(FsReadResultSchema),
    { binaryInput: false, binaryOutput: false } as const,
  ),
  readStream: rpc.call(z.object({ path: z.string() }), z.void(), {
    binaryInput: false,
    binaryOutput: true,
  } as const),
  readDir: rpc.call(
    z.object({
      path: z.string(),
      maxEntries: z.number().int().positive().optional(),
    }),
    NodeFsRpcOutcomeSchema(NodeReadDirResultSchema),
    { binaryInput: false, binaryOutput: false } as const,
  ),
  write: rpc.call(
    z.object({
      path: z.string(),
      bytes: BytesSchema,
      expectedVersion: z.string().optional(),
      create: z.boolean().optional(),
      overwrite: z.boolean().optional(),
    }),
    NodeFsRpcOutcomeSchema(FsWriteResultSchema),
    { binaryInput: false, binaryOutput: false } as const,
  ),
  writeStream: rpc.call(
    z.object({ path: z.string() }),
    NodeFsRpcOutcomeSchema(FsWriteResultSchema),
    { binaryInput: true, binaryOutput: false } as const,
  ),
  mkdir: rpc.call(z.object({ path: z.string() }), NodeFsRpcOutcomeSchema(z.null()), {
    binaryInput: false,
    binaryOutput: false,
  } as const),
  rename: rpc.call(
    z.object({
      from: z.string(),
      to: z.string(),
      expectedVersion: z.string().optional(),
    }),
    NodeFsRpcOutcomeSchema(z.object({ path: z.string(), version: z.string().optional() })),
    { binaryInput: false, binaryOutput: false } as const,
  ),
  delete: rpc.call(
    z.object({
      path: z.string(),
      recursive: z.boolean().optional(),
    }),
    NodeFsRpcOutcomeSchema(z.boolean()),
    { binaryInput: false, binaryOutput: false } as const,
  ),
  realpath: rpc.call(z.object({ path: z.string() }), NodeFsRpcOutcomeSchema(z.string()), {
    binaryInput: false,
    binaryOutput: false,
  } as const),
  grep: rpc.call(
    z.object({
      path: z.string(),
      options: FsGrepOptionsSchema,
    }),
    NodeFsRpcOutcomeSchema(
      z.object({
        matches: z
          .array(
            z.object({
              path: z.string(),
              relativePath: z.string(),
              lineNumber: z.number(),
              text: z.string(),
              isContext: z.boolean().optional(),
              isBinary: z.boolean().optional(),
              mtimeMs: z.number().optional(),
            }),
          )
          .readonly(),
        truncated: z.boolean(),
      }),
    ),
    { binaryInput: false, binaryOutput: false } as const,
  ),
  glob: rpc.call(
    z.object({
      path: z.string(),
      options: FsGlobOptionsSchema,
    }),
    NodeFsRpcOutcomeSchema(
      z.object({
        entries: z
          .array(
            z.object({
              path: z.string(),
              relativePath: z.string(),
              mtimeMs: z.number().optional(),
            }),
          )
          .readonly(),
        truncated: z.boolean(),
      }),
    ),
    { binaryInput: false, binaryOutput: false } as const,
  ),
});

export const NodeFsStreamContract = defineStreamContract("nodeFs", {
  watch: stream.channel(
    z.object({ targets: z.array(NodeWatchTargetSchema).readonly() }),
    NodeWatchEventSchema,
    { binaryInput: false } as const,
  ),
});
