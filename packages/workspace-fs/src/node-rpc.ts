import { NodeFsRpcOutcomeSchema } from "@harness/fs-node/errors";
import { defineRpcContract, rpc } from "@harness/rpc";
import { z } from "zod";

export const NodeWorkspaceEntrySchema = z.object({
  path: z.string(),
  name: z.string(),
  relativePath: z.string(),
  type: z.enum(["file", "directory"]),
  size: z.number(),
  mtimeMs: z.number(),
  ignored: z.boolean().optional(),
});

export type NodeWorkspaceEntry = z.infer<typeof NodeWorkspaceEntrySchema>;

export const NodeReadDirResultSchema = z.object({
  entries: z.array(NodeWorkspaceEntrySchema),
  truncated: z.boolean(),
});

export type NodeReadDirResult = z.infer<typeof NodeReadDirResultSchema>;

export const NodeSearchFilesResultSchema = z.object({
  items: z.array(z.object({ path: z.string(), relativePath: z.string() })),
  truncated: z.boolean(),
});

export type NodeSearchFilesResult = z.infer<typeof NodeSearchFilesResultSchema>;

export const NodeWorkspaceBrowseRpcContract = defineRpcContract("nodeWorkspaceBrowse", {
  readDir: rpc.call(
    z.object({
      root: z.string(),
      dir: z.string(),
      showIgnored: z.boolean().optional(),
    }),
    NodeFsRpcOutcomeSchema(NodeReadDirResultSchema),
    { binaryInput: false, binaryOutput: false } as const,
  ),
  searchFiles: rpc.call(
    z.object({
      root: z.string(),
      query: z.string(),
    }),
    NodeFsRpcOutcomeSchema(NodeSearchFilesResultSchema),
    { binaryInput: false, binaryOutput: false } as const,
  ),
});
