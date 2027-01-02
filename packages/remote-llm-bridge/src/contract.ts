import { brandedSchema } from "@harness/brand/zod";
import type { ModelProviderId } from "@harness/model";
import {
  ConfiguredProviderInfoSchema,
  RemoteExecutionTargetSchema,
} from "@harness/provider-manager/contract";
import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { defineStreamContract, stream } from "@harness/stream";
import { z } from "zod";

export const HostConfiguredProviderEntrySchema = z.object({
  kind: z.literal("configured"),
  id: brandedSchema<ModelProviderId>(z.string()),
  hostProviderId: brandedSchema<ModelProviderId>(z.string()),
  name: z.string(),
  execution: z.literal("remote"),
  configurable: z.literal(true),
  info: ConfiguredProviderInfoSchema,
  models: z.array(z.unknown()),
});

export const HostProxyProviderEntrySchema = z.object({
  kind: z.literal("proxy"),
  id: brandedSchema<ModelProviderId>(z.string()),
  hostProviderId: brandedSchema<ModelProviderId>(z.string()),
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
    retry: z.object({ afterMs: z.number().optional() }).optional(),
  }),
]);

export type HostLlmStreamFrame = z.infer<typeof HostLlmStreamFrameSchema>;

export const HostLlmBridgeRpcContract = defineRpcContract("hostLlmBridge", {
  listProviders: rpc.call(z.void(), z.array(HostProviderEntrySchema).readonly()),
  setExecution: rpc.call(
    z.object({
      hostProviderId: brandedSchema<ModelProviderId>(z.string()),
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
