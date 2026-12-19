import { defineRpcContract, rpc } from "@harness/rpc";
import { z } from "zod";

export const NodeFilePickerEntrySchema = z.object({
  name: z.string(),
  path: z.string(),
  type: z.enum(["file", "directory"]),
  hidden: z.boolean().optional(),
});

export type NodeFilePickerEntry = z.infer<typeof NodeFilePickerEntrySchema>;

export const NodeFilePickerListingSchema = z.object({
  path: z.string(),
  parent: z.string().nullable(),
  home: z.string(),
  separator: z.string(),
  entries: z.array(NodeFilePickerEntrySchema),
  truncated: z.boolean(),
});

export type NodeFilePickerListing = z.infer<typeof NodeFilePickerListingSchema>;

export const NodeFilePickerRpcContract = defineRpcContract("node-file-picker", {
  list: rpc.call(
    z.object({
      path: z.string().optional(),
      includeFiles: z.boolean().optional(),
      includeHidden: z.boolean().optional(),
    }),
    NodeFilePickerListingSchema,
    { binaryInput: false, binaryOutput: false } as const,
  ),
  createDirectory: rpc.call(
    z.object({
      parentPath: z.string(),
      name: z.string(),
    }),
    z.object({ path: z.string() }),
    { binaryInput: false, binaryOutput: false } as const,
  ),
  resolveSavePath: rpc.call(
    z.object({
      directory: z.string().min(1),
      name: z.string().min(1),
    }),
    z.object({ path: z.string(), exists: z.boolean() }),
    { binaryInput: false, binaryOutput: false } as const,
  ),
});
