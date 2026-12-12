import type { Branded } from "@harness/brand";
import { brandedSchema } from "@harness/brand/zod";
import { z } from "zod";

export type WorkspaceId = Branded<"WorkspaceId">;

export interface Workspace {
  readonly id: WorkspaceId;
  readonly name: string;
  readonly folders: readonly string[];
  readonly instructions: string;
  readonly defaultPresetId?: string;
}

export const WorkspaceSchema: z.ZodType<Workspace> = z.object({
  id: brandedSchema<WorkspaceId>(z.string()),
  name: z.string(),
  folders: z.array(z.string()).min(1),
  instructions: z.string(),
  defaultPresetId: z.string().min(1).optional(),
});
