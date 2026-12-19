import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStreamContract, stream } from "@harness/stream";
import { z } from "zod";
import { FsRpcOutcomeSchema } from "./errors.ts";
import { FsPath } from "./path.ts";
import {
  BytesSchema,
  FsCapabilitiesSchema,
  FsEntryTypeSchema,
  FsReadResultSchema,
  FsStatSchema,
  FsWriteResultSchema,
} from "./types.ts";

export const FsDirEntrySchema = z.object({
  path: FsPath.schema(),
  name: z.string(),
  type: FsEntryTypeSchema,
  size: z.number().optional(),
  mtimeMs: z.number().optional(),
});

export const FsReadDirResultSchema = z.object({
  entries: z.array(FsDirEntrySchema).readonly(),
  truncated: z.boolean(),
});

export const FsWatchTargetSchema = z.object({
  path: FsPath.schema(),
  recursive: z.boolean(),
  exclude: z.array(z.string()).readonly().optional(),
});

export const FsWatchEventSchema = z.union([
  z.object({
    type: z.enum(["add", "change", "unlink", "addDir", "unlinkDir"]),
    path: FsPath.schema(),
    version: z.string().optional(),
  }),
  z.object({
    type: z.enum(["reset", "overflow"]),
    path: FsPath.schema(),
    reason: z.string().optional(),
  }),
]);

export const FsRpcContract = defineRpcContract("fs", {
  capabilities: rpc.call(
    z.object({ path: FsPath.schema() }),
    FsRpcOutcomeSchema(FsCapabilitiesSchema),
    { binaryInput: false, binaryOutput: false } as const,
  ),
  stat: rpc.call(z.object({ path: FsPath.schema() }), FsRpcOutcomeSchema(FsStatSchema), {
    binaryInput: false,
    binaryOutput: false,
  } as const),
  read: rpc.call(
    z.object({
      path: FsPath.schema(),
      maxBytes: z.number().int().positive().optional(),
    }),
    FsRpcOutcomeSchema(FsReadResultSchema),
    { binaryInput: false, binaryOutput: false } as const,
  ),
  readStream: rpc.call(z.object({ path: FsPath.schema() }), z.void(), {
    binaryInput: false,
    binaryOutput: true,
  } as const),
  readDir: rpc.call(
    z.object({
      path: FsPath.schema(),
      maxEntries: z.number().int().positive().optional(),
    }),
    FsRpcOutcomeSchema(FsReadDirResultSchema),
    { binaryInput: false, binaryOutput: false } as const,
  ),
  write: rpc.call(
    z.object({
      path: FsPath.schema(),
      bytes: BytesSchema,
      expectedVersion: z.string().optional(),
      create: z.boolean().optional(),
      overwrite: z.boolean().optional(),
    }),
    FsRpcOutcomeSchema(FsWriteResultSchema),
    { binaryInput: false, binaryOutput: false } as const,
  ),
  writeStream: rpc.call(
    z.object({ path: FsPath.schema() }),
    FsRpcOutcomeSchema(FsWriteResultSchema),
    { binaryInput: true, binaryOutput: false } as const,
  ),
  mkdir: rpc.call(z.object({ path: FsPath.schema() }), FsRpcOutcomeSchema(z.null()), {
    binaryInput: false,
    binaryOutput: false,
  } as const),
  rename: rpc.call(
    z.object({
      from: FsPath.schema(),
      to: FsPath.schema(),
      expectedVersion: z.string().optional(),
    }),
    FsRpcOutcomeSchema(z.object({ path: FsPath.schema(), version: z.string().optional() })),
    { binaryInput: false, binaryOutput: false } as const,
  ),
  delete: rpc.call(
    z.object({
      path: FsPath.schema(),
      recursive: z.boolean().optional(),
    }),
    FsRpcOutcomeSchema(z.boolean()),
    { binaryInput: false, binaryOutput: false } as const,
  ),
});

export const FsStreamContract = defineStreamContract("fs", {
  watch: stream.channel(
    z.object({ targets: z.array(FsWatchTargetSchema).readonly() }),
    FsWatchEventSchema,
    { binaryInput: false } as const,
  ),
});
