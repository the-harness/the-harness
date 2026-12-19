import { FsRpcOutcomeSchema, OsFsPath } from "@harness/fs";
import type { RemotePackageDescriptor } from "@harness/remote-package/types";
import { defineRpcContract, rpc } from "@harness/rpc";
import { SessionDigest } from "@harness/session-digest/types";
import { ValidOsFsPathSchema } from "@harness/workspace-catalog/types";
import { z } from "zod";

export const WORKSPACE_BROWSE_EXECUTOR_MODULE: RemotePackageDescriptor = {
  id: "@harness/workspace-fs/executor",
  revision: "v1",
};

export const workspaceRootsField = SessionDigest.defineField(
  "core:ui-workspace:workspaceRoots",
  z.array(ValidOsFsPathSchema),
);

export const WorkspaceEntrySchema = z.object({
  path: OsFsPath.schema(),
  name: z.string(),
  relativePath: z.string(),
  type: z.enum(["file", "directory"]),
  size: z.number(),
  mtimeMs: z.number(),
  ignored: z.boolean().optional(),
});

export type WorkspaceEntry = z.infer<typeof WorkspaceEntrySchema>;

export const ReadDirResultSchema = z.object({
  entries: z.array(WorkspaceEntrySchema),
  truncated: z.boolean(),
});

export type ReadDirResult = z.infer<typeof ReadDirResultSchema>;

export const SearchFilesItemSchema = z.object({
  path: OsFsPath.schema(),
  relativePath: z.string(),
});

export type SearchFilesItem = z.infer<typeof SearchFilesItemSchema>;

export const SearchFilesResultSchema = z.object({
  items: z.array(SearchFilesItemSchema),
  truncated: z.boolean(),
});

export type SearchFilesResult = z.infer<typeof SearchFilesResultSchema>;

export interface WorkspaceWatchEvent {
  readonly type: "add" | "change" | "unlink" | "addDir" | "unlinkDir" | "reset" | "overflow";
  readonly root: OsFsPath;
  readonly relativePath: string;
  readonly path: OsFsPath;
}

export const WorkspaceBrowseRpcContract = defineRpcContract("workspaceBrowse", {
  readDir: rpc.call(
    z.object({
      root: OsFsPath.schema(),
      dir: OsFsPath.schema(),
      showIgnored: z.boolean().optional(),
    }),
    FsRpcOutcomeSchema(ReadDirResultSchema),
    { binaryInput: false, binaryOutput: false } as const,
  ),
  searchFiles: rpc.call(
    z.object({
      root: OsFsPath.schema(),
      query: z.string(),
    }),
    FsRpcOutcomeSchema(SearchFilesResultSchema),
    { binaryInput: false, binaryOutput: false } as const,
  ),
  setSessionRoots: rpc.call(
    z.object({
      sessionId: z.string(),
      roots: z.array(ValidOsFsPathSchema),
    }),
    z.void(),
    { binaryInput: false, binaryOutput: false } as const,
  ),
});
