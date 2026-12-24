import { brandedSchema } from "@harness/brand/zod";
import { OsFsPath, type FsExecutorId } from "@harness/fs";
import { defineRpcContract, rpc } from "@harness/rpc";
import { z } from "zod";

const FsExecutorIdSchema = brandedSchema<FsExecutorId>(z.string().min(1));

export const FilePickerEntrySchema = z.object({
  name: z.string(),
  path: OsFsPath.schema(),
  type: z.enum(["file", "directory"]),
  hidden: z.boolean().optional(),
});

export type FilePickerEntry = z.infer<typeof FilePickerEntrySchema>;

export const FilePickerListingSchema = z.object({
  path: OsFsPath.schema(),
  parent: OsFsPath.schema().nullable(),
  home: OsFsPath.schema(),
  separator: z.string(),
  entries: z.array(FilePickerEntrySchema),
  truncated: z.boolean(),
});

export type FilePickerListing = z.infer<typeof FilePickerListingSchema>;

export const FilePickerRpcContract = defineRpcContract("file-picker", {
  list: rpc.call(
    z.object({
      executorId: FsExecutorIdSchema.optional(),
      path: z.string().optional(),
      includeFiles: z.boolean().optional(),
      includeHidden: z.boolean().optional(),
    }),
    FilePickerListingSchema,
    { binaryInput: false, binaryOutput: false } as const,
  ),
  createDirectory: rpc.call(
    z.object({
      executorId: FsExecutorIdSchema.optional(),
      parentPath: z.string(),
      name: z.string(),
    }),
    z.object({ path: OsFsPath.schema() }),
    { binaryInput: false, binaryOutput: false } as const,
  ),
  resolveSavePath: rpc.call(
    z.object({
      executorId: FsExecutorIdSchema.optional(),
      directory: z.string().min(1),
      name: z.string().min(1),
    }),
    z.object({ path: OsFsPath.schema(), exists: z.boolean() }),
    { binaryInput: false, binaryOutput: false } as const,
  ),
});

export {
  NodeFilePickerEntrySchema,
  NodeFilePickerListingSchema,
  NodeFilePickerRpcContract,
  type NodeFilePickerEntry,
  type NodeFilePickerListing,
} from "./node-file-picker-contract.ts";
