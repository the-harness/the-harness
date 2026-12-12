import type { AgentPresetId } from "@harness/agent-preset/types";
import { brandedSchema } from "@harness/brand/zod";
import { defineRpcContract, rpc } from "@harness/rpc";
import type { SessionId } from "@harness/session-manager/types";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { z } from "zod";

export const AcpPermissionModeSchema = z.enum(["ask", "auto"]);
export type AcpPermissionMode = z.infer<typeof AcpPermissionModeSchema>;

export const AcpAgentSummarySchema = z.object({
  id: brandedSchema<AgentPresetId>(z.string().min(1)),
  name: z.string().min(1),
  description: z.string().optional(),
  command: z.string().min(1),
  args: z.array(z.string()).readonly(),
  env: z.record(z.string(), z.string()).readonly().optional(),
  permissionMode: AcpPermissionModeSchema,
  revision: z.string().min(1),
});

export type AcpAgentSummary = z.infer<typeof AcpAgentSummarySchema>;

export const AcpCatalogEntrySchema = z.object({
  id: brandedSchema<AgentPresetId>(z.string().min(1)),
  name: z.string().min(1),
  description: z.string(),
  icon: z
    .object({
      src: z.string(),
      monochrome: z.boolean().optional(),
    })
    .optional(),
  command: z.string().min(1),
  args: z.array(z.string()).readonly(),
  env: z.record(z.string(), z.string()).readonly().optional(),
  permissionMode: AcpPermissionModeSchema,
  installUrl: z.string().url(),
  available: z.boolean(),
});

export type AcpCatalogEntry = z.infer<typeof AcpCatalogEntrySchema>;

export const AcpQuotaBucketSchema = z.object({
  id: z.string(),
  name: z.string(),
  window: z.string(),
  remainingPercent: z.number().nullable(),
  resetTime: z.string().nullable(),
});

export const AcpQuotaGroupSchema = z.object({
  name: z.string(),
  buckets: z.array(AcpQuotaBucketSchema).readonly(),
});

export const AcpQuotaSchema = z.object({
  groups: z.array(AcpQuotaGroupSchema).readonly(),
});

export type AcpQuota = z.infer<typeof AcpQuotaSchema>;

export const SaveAcpAgentSchema = z.object({
  id: brandedSchema<AgentPresetId>(z.string().trim().min(1).regex(/^[a-zA-Z0-9._:-]+$/)),
  name: z.string().trim().min(1),
  description: z.string().trim().optional(),
  command: z.string().trim().min(1),
  args: z.array(z.string()).readonly().default([]),
  env: z.record(z.string(), z.string()).readonly().optional(),
  permissionMode: AcpPermissionModeSchema.default("ask"),
  revision: z.string().min(1).optional(),
});

export type SaveAcpAgent = z.infer<typeof SaveAcpAgentSchema>;

export const AcpAgentsContract = defineRpcContract("acpAgents", {
  list: rpc.call(z.void(), z.array(AcpAgentSummarySchema).readonly()),
  catalog: rpc.call(z.void(), z.array(AcpCatalogEntrySchema).readonly()),
  save: rpc.call(SaveAcpAgentSchema, AcpAgentSummarySchema),
  reset: rpc.call(z.object({ id: brandedSchema<AgentPresetId>(z.string().min(1)), revision: z.string().min(1) }), AcpAgentSummarySchema),
  remove: rpc.call(z.object({ id: brandedSchema<AgentPresetId>(z.string().min(1)), revision: z.string().min(1) }), z.void()),
  quota: rpc.call(z.object({ id: brandedSchema<AgentPresetId>(z.string().min(1)) }), AcpQuotaSchema),
  setMode: rpc.call(z.object({ sessionId: brandedSchema<SessionId>(z.string()), mode: z.string() }), z.void()),
});

export const AcpAgentsStateSyncContract = defineStateSyncContract("acpAgents", {
  revision: stateSync.value(z.string()),
});
