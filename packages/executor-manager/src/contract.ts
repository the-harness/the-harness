import type { Branded } from "@harness/brand";
import { brandedSchema } from "@harness/brand/zod";
import type { OsFsPath } from "@harness/fs";
import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { defineStreamContract, stream } from "@harness/stream";
import { z } from "zod";

export const ExecutorModuleContract = defineRpcContract("executor-module", {
  load: rpc.call(
    z.object({
      id: z.string().min(1),
      revision: z.string().min(1),
      dependencies: z.record(z.string(), z.string()).optional(),
    }),
    z.void(),
  ),
});

export const ExecutorSessionContract = defineStreamContract("executor-session", {
  open: stream.channel(z.object({ cwd: z.string().optional() }).optional(), z.string().min(1)),
});

export type RemoteExecutorId = Branded<"RemoteExecutorId">;

export const ExecutorHostEntrySchema = z.object({
  id: brandedSchema<RemoteExecutorId>(z.string()),
  label: z.string(),
  detail: z.string().optional(),
  host: z.string().optional(),
  port: z.number().int().positive().optional(),
  user: z.string().optional(),
  identityFile: z.string().optional(),
  source: z.enum(["configured", "ssh-config"]),
  status: z.enum(["idle", "connecting", "connected", "error"]),
  error: z.string().optional(),
});

export type ExecutorHostEntry = z.infer<typeof ExecutorHostEntrySchema>;

export const AddSshExecutorInputSchema = z.object({
  label: z.string().optional(),
  host: z.string().min(1),
  port: z.number().int().positive().optional(),
  user: z.string().optional(),
  identityFile: z.string().optional(),
});

export type AddSshExecutorInput = z.infer<typeof AddSshExecutorInputSchema>;

// Avoid runtime @harness/fs import: plain Node stdio executors load ExecutorModuleContract from this file.
function isOsFsPathLike(value: unknown): value is OsFsPath {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  if (typeof record["harnessId"] !== "string" || record["harnessId"].length === 0) return false;
  if (typeof record["path"] !== "string" || record["path"].length === 0) return false;
  if (
    record["executorId"] !== undefined &&
    (typeof record["executorId"] !== "string" || record["executorId"].length === 0)
  ) {
    return false;
  }
  return true;
}

const OsFsPathLikeSchema = z.custom<OsFsPath>(isOsFsPathLike, {
  message: "Expected OsFsPath-like object with non-empty harnessId and path",
});

const ExecutorDirectoryListingSchema = z.object({
  path: OsFsPathLikeSchema,
  parent: OsFsPathLikeSchema.nullable(),
  home: OsFsPathLikeSchema,
  separator: z.string(),
  entries: z.array(
    z.object({
      name: z.string(),
      path: OsFsPathLikeSchema,
      type: z.enum(["file", "directory"]),
      hidden: z.boolean().optional(),
    }),
  ),
  truncated: z.boolean(),
});

export const ExecutorHostRpcContract = defineRpcContract("executor-host", {
  list: rpc.call(z.void(), z.array(ExecutorHostEntrySchema).readonly()),
  addSsh: rpc.call(AddSshExecutorInputSchema, ExecutorHostEntrySchema),
  remove: rpc.call(z.object({ executorId: brandedSchema<RemoteExecutorId>(z.string()) }), z.boolean()),
  connect: rpc.call(z.object({ executorId: brandedSchema<RemoteExecutorId>(z.string()) }), ExecutorHostEntrySchema),
  listDirectory: rpc.call(
    z.object({
      executorId: brandedSchema<RemoteExecutorId>(z.string()),
      path: z.string().optional(),
      includeFiles: z.boolean().optional(),
      includeHidden: z.boolean().optional(),
    }),
    ExecutorDirectoryListingSchema,
  ),
  createDirectory: rpc.call(
    z.object({
      executorId: brandedSchema<RemoteExecutorId>(z.string()),
      parentPath: z.string(),
      name: z.string(),
    }),
    z.object({ path: OsFsPathLikeSchema }),
  ),
});

export const ExecutorHostStateSyncContract = defineStateSyncContract("executor-host", {
  executors: stateSync.array(ExecutorHostEntrySchema),
});

export function sanitizeExecutorToolPrefix(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/^ssh:/, "")
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return cleaned || "executor";
}
