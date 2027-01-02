import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStreamContract, stream } from "@harness/stream";
import { z } from "zod";
export {
  BrowserSession,
  type BrowserDialogEvent,
  type EvalError,
  type EvalOptions,
  type EvalResult,
} from "@harness/browser";

export interface SsrfPolicy {
  readonly allowLocalHosts?: boolean;
  readonly blockedPorts?: readonly number[];
}

export interface BrowserProxyConfig {
  readonly port?: number;
  readonly hostOrigin?: string;
  readonly https?: boolean;
  readonly coi?: boolean;
  readonly certsDir?: string;
  readonly ssrf?: SsrfPolicy;
}

export interface BrowserAgentActivity {
  readonly label: string;
  readonly detail?: string;
}

export function normalizeBrowserAddress(input: string): string {
  const value = input.trim();
  const hasHttpScheme = /^https?:\/\//i.test(value);
  const hasOtherScheme = /^[a-z][\w+.-]*:(?!\d+(?:[/?#]|$))/i.test(value);
  const target = URL.parse(hasHttpScheme ? value : `https://${value}`);
  if (
    !target ||
    target.username ||
    target.password ||
    (!hasHttpScheme && (hasOtherScheme || /^[./\\?#]/.test(value)))
  ) {
    throw new Error("Enter a valid HTTP or HTTPS address with a host and without credentials.");
  }
  return target.href;
}

const downloadRecordSchema = z.object({
  id: z.string(),
  url: z.string(),
  filename: z.string(),
  contentType: z.string(),
  contentLength: z.number().nullable(),
  timestamp: z.number(),
});

export type BrowserDownloadRecord = z.infer<typeof downloadRecordSchema>;

const evalErrorSchema = z.object({
  name: z.string(),
  message: z.string(),
  stack: z.string().optional(),
});

const jsonOnly = { binaryInput: false, binaryOutput: false } as const;

export const BrowserUiBridgeCommandSchema = z.object({
  commandId: z.string(),
  sessionId: z.string().optional(),
  agentGrant: z.string().min(1).optional(),
  type: z.enum(["openTab", "navigate", "reload", "eval", "ensureModule"]),
  payload: z.record(z.string(), z.unknown()).optional(),
});

export type BrowserUiBridgeCommand = z.infer<typeof BrowserUiBridgeCommandSchema>;

export const BrowserUiBridgeStreamContract = defineStreamContract("browser-ui-bridge", {
  commands: stream.channel(
    z.object({ clientId: z.string().min(1).optional() }).optional(),
    BrowserUiBridgeCommandSchema,
    { binaryInput: false } as const,
  ),
});

export const BrowserProxyRpcContract = defineRpcContract("browser-proxy", {
  port: rpc.call(z.void(), z.number(), jsonOnly),
  sessionInfo: rpc.call(
    z.void(),
    z.object({ port: z.number(), sessionNonce: z.string() }),
    jsonOnly,
  ),
  consumeFrameToken: rpc.call(
    z.object({ token: z.string().min(1), origin: z.string().min(1) }),
    z.boolean(),
    jsonOnly,
  ),
  encodeUrl: rpc.call(
    z.object({ url: z.string() }),
    z.object({ targetUrl: z.string(), proxyUrl: z.string(), proxyOrigin: z.string() }),
    jsonOnly,
  ),
  decodeUrl: rpc.call(z.object({ url: z.string() }), z.object({ targetUrl: z.string() }), jsonOnly),
  getDownloads: rpc.call(z.void(), z.array(downloadRecordSchema), jsonOnly),
  clearDownloads: rpc.call(z.void(), z.void(), jsonOnly),
});

export const BrowserUiBridgeRpcContract = defineRpcContract("browser-ui-bridge", {
  registerHostOrigin: rpc.call(z.object({ origin: z.string().min(1) }), z.void(), jsonOnly),
  updateClientState: rpc.call(
    z.object({
      clientId: z.string().min(1),
      canOpenTabs: z.boolean(),
      activeOwnerId: z.string().min(1).nullable().optional(),
      visible: z.boolean().optional(),
      focused: z.boolean().optional(),
    }),
    z.void(),
    jsonOnly,
  ),
  registerSession: rpc.call(
    z.object({
      sessionId: z.string().min(1),
      agentGrant: z.string().min(1).nullable(),
      clientId: z.string().min(1).optional(),
      url: z.string().optional(),
      title: z.string().optional(),
    }),
    z.void(),
    jsonOnly,
  ),
  unregisterSession: rpc.call(
    z.object({ sessionId: z.string().min(1), clientId: z.string().min(1) }),
    z.void(),
    jsonOnly,
  ),
  updateSessionState: rpc.call(
    z.object({
      sessionId: z.string().min(1),
      url: z.string().optional(),
      title: z.string().optional(),
      loading: z.boolean().optional(),
      agentGrant: z.string().min(1),
      dialog: z
        .object({
          type: z.enum(["alert", "confirm", "prompt", "beforeunload"]),
          message: z.string().max(500),
          timestamp: z.number(),
        })
        .nullable()
        .optional(),
    }),
    z.void(),
    jsonOnly,
  ),
  reportCommandResult: rpc.call(
    z.object({
      commandId: z.string().min(1),
      ok: z.boolean(),
      value: z.unknown().optional(),
      error: evalErrorSchema.optional(),
    }),
    z.void(),
    jsonOnly,
  ),
});
