import { ExtensibleFields, ExtensibleVariants, variant } from "@harness/variants";
import { z } from "zod";

export class SessionMeta extends ExtensibleFields {}

// Features can register variants for their own session sources.
@variant("core:session-catalog:origin")
export class SessionOrigin extends ExtensibleVariants {}

export const SessionOriginField = SessionMeta.defineField(
  "core:session-catalog:origin",
  SessionOrigin.schema(),
);

export const SessionSummarySchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  parentId: z.string().optional(),
  title: z.string().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
  pinnedAt: z.number().optional(),
  draft: z.literal(true).optional(),
  modelId: z.string().optional(),
  presetId: z.string().optional(),
  meta: z.record(z.string(), z.unknown()).optional(),
});

type SummaryFields = z.infer<typeof SessionSummarySchema>;

export type SessionSummary = Readonly<Omit<SummaryFields, "meta">> & {
  readonly meta?: Readonly<Record<string, unknown>>;
};
