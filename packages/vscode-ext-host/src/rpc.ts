import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { defineStreamContract, stream } from "@harness/stream";
import { z } from "zod";
import type { ExtHostWireError } from "./wire-error.ts";

export interface ExtHostMainCallEvent {
  sessionId: string;
  requestId: string;
  method: string;
  args: unknown[];
}

export interface ExtHostMainNotifyBatchEvent {
  sessionId: string;
  batch: [string, unknown[]][];
}

export type ExtHostStreamEvent =
  | ExtHostMainCallEvent
  | ExtHostMainNotifyBatchEvent
  | { ready: true };

export type ResolveMainCallInput = {
  sessionId: string;
  requestId: string;
  result?: unknown;
} & Partial<ExtHostWireError>;

const passThrough = <T>() => z.custom<T>(() => true);

export const ExtHostMainCallEventSchema = passThrough<ExtHostMainCallEvent>();

export const LegacyExtensionSecretsSchema = z.array(
  z.object({
    extensionId: z.string().min(1),
    key: z.string(),
    value: z.string(),
  }),
);

export const ExtHostRpcContract = defineRpcContract("extHost", {
  scanExtensions: rpc.call(
    z.object({ extensionsDir: z.string() }),
    passThrough<import("./manifest.ts").ExtensionManifest[]>(),
  ),
  removeContentExtension: rpc.call(z.object({ extensionId: z.string().min(1) }), z.boolean()),
  removeExtension: rpc.call(z.object({ extensionId: z.string().min(1) }), z.boolean()),
  getContributions: rpc.call(
    z.object({}),
    passThrough<import("@harness/vscode-contributions").ExtensionContributionSnapshot[]>(),
  ),
  startSession: rpc.call(
    z.object({
      sessionId: z.string(),
      workspaceRoots: z.array(z.string()),
      initialState: passThrough<Record<string, unknown>>().optional(),
    }),
    z.void(),
  ),
  stopSession: rpc.call(z.object({ sessionId: z.string() }), z.void()),
  activateByEvent: rpc.call(z.object({ sessionId: z.string(), event: z.string() }), z.void()),
  executeCommand: rpc.call(
    z.object({
      sessionId: z.string(),
      command: z.string(),
      args: passThrough<unknown[]>().optional(),
    }),
    z.unknown(),
  ),
  syncMcpProvider: rpc.call(z.object({ sessionId: z.string(), providerId: z.string() }), z.void()),
  dropMcpProvider: rpc.call(z.object({ sessionId: z.string(), providerId: z.string() }), z.void()),
  importLegacySecrets: rpc.call(
    LegacyExtensionSecretsSchema,
    z.array(z.number().int().nonnegative()),
  ),
  resolveMainCall: rpc.call(passThrough<ResolveMainCallInput>(), z.void()),
});

export const ExtHostStreamContract = defineStreamContract("extHost", {
  events: stream.channel(
    z.object({ sessionId: z.string() }),
    passThrough<ExtHostStreamEvent>(),
  ),
});

export const ExtHostStateSyncContract = defineStateSyncContract("extHost", {
  contributionsVersion: stateSync.value(z.string()),
});
