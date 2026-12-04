import {
  ConfiguredModelSchema,
  ProviderSummarySchema,
  RemoteExecutionTargetSchema,
} from "@harness/configured-model-providers/contract";
import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { defineStreamContract, stream } from "@harness/stream";
import { z } from "zod";

export const HostConfiguredProviderEntrySchema = z.object({
  kind: z.literal("configured"),
  id: z.string(),
  hostProviderId: z.string(),
  name: z.string(),
  execution: z.literal("remote"),
  configurable: z.literal(true),
  summary: ProviderSummarySchema,
  apiKey: z.string().optional(),
  catalog: z.array(ConfiguredModelSchema).optional(),
  models: z.array(z.unknown()),
});

export const HostProxyProviderEntrySchema = z.object({
  kind: z.literal("proxy"),
  id: z.string(),
  hostProviderId: z.string(),
  name: z.string(),
  baseUrl: z.string().optional(),
  execution: z.literal("host"),
  configurable: z.boolean(),
  models: z.array(z.unknown()),
});

export const HostProviderEntrySchema = z.discriminatedUnion("kind", [
  HostConfiguredProviderEntrySchema,
  HostProxyProviderEntrySchema,
]);

export type HostProviderEntry = z.infer<typeof HostProviderEntrySchema>;

export const HostLlmStreamFrameSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("chunk"),
    chunk: z.unknown(),
  }),
  z.object({
    type: z.literal("error"),
    message: z.string(),
    retryable: z.boolean().optional(),
  }),
]);

export type HostLlmStreamFrame = z.infer<typeof HostLlmStreamFrameSchema>;

export const HostLlmBridgeRpcContract = defineRpcContract("hostLlmBridge", {
  listProviders: rpc.call(z.void(), z.array(HostProviderEntrySchema).readonly()),
  setExecution: rpc.call(
    z.object({
      hostProviderId: z.string(),
      execution: RemoteExecutionTargetSchema,
    }),
    z.void(),
  ),
});

export const HostLlmBridgeStateSyncContract = defineStateSyncContract("hostLlmBridge", {
  revision: stateSync.value(z.string()),
});

export const HostLlmBridgeStreamContract = defineStreamContract("hostLlmBridge", {
  stream: stream.channel(z.record(z.string(), z.unknown()), HostLlmStreamFrameSchema),
});
