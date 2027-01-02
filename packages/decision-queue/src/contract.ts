import { brandedSchema } from "@harness/brand/zod";
import { defineRpcContract, rpc } from "@harness/rpc";
import type { SessionId } from "@harness/session-manager/types";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import type { WorkspaceId } from "@harness/workspace-catalog/types";
import { z } from "zod";
import type {
  DecisionEnqueueInput,
  DecisionEvidence,
  DecisionItem,
  DecisionOption,
  DecisionResolution,
  DecisionStatus,
} from "./types.ts";

export const DecisionOptionSchema: z.ZodType<DecisionOption> = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  recommended: z.boolean().optional(),
});

export const DecisionEvidenceSchema: z.ZodType<DecisionEvidence> = z.object({
  label: z.string().min(1),
  urlOrPath: z.string().min(1),
});

export const DecisionResolutionSchema: z.ZodType<DecisionResolution> = z.object({
  optionId: z.string().min(1),
  note: z.string().optional(),
  resolvedAt: z.number(),
});

export const DecisionStatusSchema: z.ZodType<DecisionStatus> = z.enum(["pending", "resolved"]);

export const DecisionItemSchema: z.ZodType<DecisionItem> = z.object({
  id: z.string().min(1),
  kind: z.string().min(1),
  title: z.string().min(1),
  summary: z.string().min(1),
  evidence: z.array(DecisionEvidenceSchema).readonly().optional(),
  options: z.array(DecisionOptionSchema).min(1).readonly(),
  replyToSessionId: brandedSchema<SessionId>(z.string().min(1)).optional(),
  status: DecisionStatusSchema,
  createdAt: z.number(),
  resolution: DecisionResolutionSchema.optional(),
});

export const DecisionEnqueueInputSchema: z.ZodType<DecisionEnqueueInput> = z.object({
  kind: z.string().min(1),
  title: z.string().min(1),
  summary: z.string().min(1),
  evidence: z.array(DecisionEvidenceSchema).readonly().optional(),
  options: z.array(DecisionOptionSchema).min(1).readonly(),
  replyToSessionId: brandedSchema<SessionId>(z.string().min(1)).optional(),
});

export const DecisionResolveRpcInputSchema = z.object({
  id: z.string().min(1),
  optionId: z.string().min(1),
  note: z.string().optional(),
});

export type DecisionResolveRpcInput = z.infer<typeof DecisionResolveRpcInputSchema>;

export const StartOrchestratorInputSchema = z
  .object({
    workspaceId: brandedSchema<WorkspaceId>(z.string().min(1)).optional(),
  })
  .optional();

export const SendToOrchestratorInputSchema = z.object({
  prompt: z.string().min(1),
  workspaceId: brandedSchema<WorkspaceId>(z.string().min(1)).optional(),
});

export const OrchestratorResultSchema = z.object({
  sessionId: brandedSchema<SessionId>(z.string().min(1)),
  created: z.boolean(),
});

export type OrchestratorResult = z.infer<typeof OrchestratorResultSchema>;

export const DecisionQueueStateSyncContract = defineStateSyncContract("decisionQueue", {
  items: stateSync.value(z.array(DecisionItemSchema).readonly()),
});

export const DecisionQueueRpcContract = defineRpcContract("decisionQueue", {
  enqueue: rpc.call(DecisionEnqueueInputSchema, DecisionItemSchema),
  resolve: rpc.call(DecisionResolveRpcInputSchema, DecisionItemSchema),
  startOrchestrator: rpc.call(StartOrchestratorInputSchema, OrchestratorResultSchema),
  sendToOrchestrator: rpc.call(SendToOrchestratorInputSchema, OrchestratorResultSchema),
});
