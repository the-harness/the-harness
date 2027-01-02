import { defineRpcContract, rpc } from "@harness/rpc";
import { z } from "zod";

export const AsrProviderInfoSchema = z.object({
  id: z.string(),
  label: z.string(),
  supportsStreaming: z.boolean(),
});

export const AsrStatusOutputSchema = z.object({
  available: z.boolean(),
  defaultProviderId: z.string().optional(),
  providers: z.array(AsrProviderInfoSchema),
});

export const AsrStartInputSchema = z.object({
  providerId: z.string().optional(),
});

export const AsrStartOutputSchema = z.object({
  sessionId: z.string(),
  providerId: z.string(),
  supportsStreaming: z.boolean(),
});

export const AsrPushInputSchema = z.object({
  sessionId: z.string(),
  pcmBase64: z.string(),
});

export const AsrSessionIdInputSchema = z.object({
  sessionId: z.string(),
});

export const AsrFinishOutputSchema = z.object({
  text: z.string(),
  durationMs: z.number().optional(),
});

export const AsrStreamEventSchema = z.object({
  type: z.enum(["ready", "partial", "final", "error"]),
  text: z.string().optional(),
  message: z.string().optional(),
});

export type AsrStreamEventDto = z.infer<typeof AsrStreamEventSchema>;

export const AsrRpcContract = defineRpcContract("asr", {
  status: rpc.call(z.void(), AsrStatusOutputSchema),
  start: rpc.call(AsrStartInputSchema, AsrStartOutputSchema),
  push: rpc.call(AsrPushInputSchema, z.void()),
  finish: rpc.call(AsrSessionIdInputSchema, AsrFinishOutputSchema),
  cancel: rpc.call(AsrSessionIdInputSchema, z.void()),
  events: rpc.call(AsrSessionIdInputSchema, z.void(), { binaryOutput: true }),
});
