import { OsFsPath } from "@harness/fs";
import { MessageMeta } from "@harness/llm";
import { z } from "zod";

export const ToolExecutionTargetSchema = z.object({
  cwd: OsFsPath.schema(),
  toolName: z.string().min(1).optional(),
  prefix: z.string().min(1).optional(),
});

export type ToolExecutionTarget = z.infer<typeof ToolExecutionTargetSchema>;

export const ToolExecutionTargetField = MessageMeta.defineField(
  "core:executor-manager:tool-target",
  ToolExecutionTargetSchema,
);

export function resolveToolPath(rawPath: string, cwd: OsFsPath): OsFsPath | undefined {
  if (!rawPath || rawPath === "~" || rawPath.startsWith("~/") || rawPath.startsWith("~\\")) {
    return undefined;
  }
  const targetMeta = {
    harnessId: cwd.harnessId,
    ...(cwd.executorId !== undefined ? { executorId: cwd.executorId } : {}),
  };
  try {
    if (rawPath.startsWith("/")) {
      return OsFsPath.create({ ...targetMeta, path: "/" }).join(rawPath);
    }
    if (/^[A-Za-z]:[\\/]/.test(rawPath)) {
      const driveRoot = `${rawPath[0]!.toUpperCase()}:\\`;
      return OsFsPath.create({ ...targetMeta, path: driveRoot }).join(rawPath.slice(3));
    }
    if (rawPath.startsWith("\\\\") && !rawPath.startsWith("\\\\\\")) {
      const parts = rawPath.slice(2).split(/[\\/]+/);
      const [server, share, ...rest] = parts;
      if (!server || !share) return undefined;
      return OsFsPath.create({ ...targetMeta, path: `\\\\${server}\\${share}` }).join(...rest);
    }
    return cwd.join(rawPath);
  } catch {
    return undefined;
  }
}
