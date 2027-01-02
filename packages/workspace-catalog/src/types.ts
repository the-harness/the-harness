import type { Branded } from "@harness/brand";
import { brandedSchema } from "@harness/brand/zod";
import { OsFsPath, type FsExecutorId } from "@harness/fs";
import type { HarnessId } from "@harness/harness-identity/types";
import { z } from "zod";

export type WorkspaceId = Branded<"WorkspaceId">;

export interface WorkspaceExecutor {
  readonly executorId?: FsExecutorId; // undefined = local OS
  readonly prefix?: string; // tool prefix when 2+ executors are configured
  readonly folders: readonly OsFsPath[]; // non-empty; folders[0] is the executor's default cwd
}

export interface Workspace {
  readonly id: WorkspaceId;
  readonly name: string;
  readonly executors: readonly WorkspaceExecutor[]; // unique executorId per entry (may be empty)
  readonly defaultPresetId?: string;
}

export function workspaceFolders(
  workspace: Pick<Workspace, "executors"> | undefined,
): readonly OsFsPath[] {
  return workspace ? workspace.executors.flatMap((executor) => executor.folders) : [];
}

export const ValidOsFsPathSchema: z.ZodType<OsFsPath> = OsFsPath.schema();

export function createWorkspaceSchema(harnessId?: HarnessId): z.ZodType<Workspace> {
  const folderSchema =
    harnessId === undefined
      ? ValidOsFsPathSchema
      : ValidOsFsPathSchema.superRefine((value, ctx) => {
          if (value.harnessId !== harnessId) {
            ctx.addIssue({
              code: "custom",
              message: `Workspace folder harnessId "${value.harnessId}" does not match "${harnessId}"`,
            });
          }
        });
  const executorSchema: z.ZodType<WorkspaceExecutor> = z
    .object({
      executorId: brandedSchema<FsExecutorId>(z.string().min(1)).optional(),
      prefix: z.string().min(1).optional(),
      folders: z.array(folderSchema).min(1),
    })
    .superRefine((exec, ctx) => {
      for (const [index, folder] of exec.folders.entries()) {
        if (folder.executorId !== exec.executorId) {
          ctx.addIssue({
            code: "custom",
            path: ["folders", index],
            message: `Folder executorId "${folder.executorId ?? "local"}" does not match executor "${exec.executorId ?? "local"}"`,
          });
        }
      }
    });
  return z.object({
    id: brandedSchema<WorkspaceId>(z.string()),
    name: z.string(),
    executors: z
      .array(executorSchema)
      .superRefine((executors, ctx) => {
        const seen = new Set<string>();
        for (const [index, exec] of executors.entries()) {
          const key = exec.executorId ?? "";
          if (seen.has(key)) {
            ctx.addIssue({
              code: "custom",
              path: [index, "executorId"],
              message: `Duplicate workspace executor "${exec.executorId ?? "local"}"`,
            });
          }
          seen.add(key);
        }
      }),
    defaultPresetId: z.string().min(1).optional(),
  });
}

export const WorkspaceSchema: z.ZodType<Workspace> = createWorkspaceSchema();
