import { defineRpcContract, rpc } from "@harness/rpc";
import { defineStateSyncContract, stateSync } from "@harness/state-sync";
import { z } from "zod";

export const McpServerStatusSchema = z.enum([
  "disconnected",
  "connecting",
  "connected",
  "failed",
  "disabled",
  "needs_auth",
]);
export type McpServerStatus = z.infer<typeof McpServerStatusSchema>;

export const McpServerSourceSchema = z.enum([
  "configured",
  "user",
  "project",
  "extension",
  "runtime",
]);
export type McpServerSource = z.infer<typeof McpServerSourceSchema>;

export const McpAuthModeSchema = z.enum(["none", "bearer", "oauth"]);
export type McpAuthMode = z.infer<typeof McpAuthModeSchema>;

export const McpAuthStatusSchema = z.enum([
  "none",
  "bearer",
  "oauth_needed",
  "oauth_connected",
  "oauth_pending",
]);
export type McpAuthStatus = z.infer<typeof McpAuthStatusSchema>;

export const McpHttpUrlSchema = z
  .string()
  .trim()
  .max(2048)
  .refine((value) => {
    const url = URL.parse(value);
    return (
      url !== null &&
      (url.protocol === "http:" || url.protocol === "https:") &&
      !url.username &&
      !url.password &&
      !url.hash
    );
  }, "Enter an HTTP or HTTPS URL without credentials or a fragment.");

const ServerIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/, {
    error: "Use letters, numbers, dots, underscores, colons, or hyphens for the server ID.",
  });

export const McpOAuthSummarySchema = z.object({
  clientId: z.string().trim().max(500).optional(),
  hasClientSecret: z.boolean().optional(),
  scopes: z.array(z.string().trim().min(1)).max(50).readonly().optional(),
  callbackPort: z.number().int().min(1024).max(65535).optional(),
});
export type McpOAuthSummary = z.infer<typeof McpOAuthSummarySchema>;

export const McpToolInfoSchema = z.object({
  serverId: z.string(),
  rawName: z.string(),
  qualifiedName: z.string(),
  description: z.string().optional(),
  inputSchema: z.record(z.string(), z.unknown()).optional(),
  enabled: z.boolean().optional(),
});
export type McpToolInfo = z.infer<typeof McpToolInfoSchema>;

export const McpResourceInfoSchema = z.object({
  serverId: z.string(),
  uri: z.string(),
  name: z.string(),
  description: z.string().optional(),
  mimeType: z.string().optional(),
});
export type McpResourceInfo = z.infer<typeof McpResourceInfoSchema>;

export const McpResourceTemplateInfoSchema = z.object({
  serverId: z.string(),
  uriTemplate: z.string(),
  name: z.string(),
  description: z.string().optional(),
  mimeType: z.string().optional(),
});
export type McpResourceTemplateInfo = z.infer<typeof McpResourceTemplateInfoSchema>;

export const McpPromptArgumentSchema = z.object({
  name: z.string(),
  description: z.string().optional(),
  required: z.boolean().optional(),
});
export type McpPromptArgument = z.infer<typeof McpPromptArgumentSchema>;

export const McpPromptInfoSchema = z.object({
  serverId: z.string(),
  name: z.string(),
  description: z.string().optional(),
  arguments: z.array(McpPromptArgumentSchema).readonly().optional(),
});
export type McpPromptInfo = z.infer<typeof McpPromptInfoSchema>;

export const McpServerSnapshotSchema = z.object({
  id: z.string(),
  name: z.string(),
  source: McpServerSourceSchema,
  readonly: z.boolean(),
  transport: z.enum(["stdio", "http", "sse"]),
  enabled: z.boolean(),
  status: McpServerStatusSchema,
  error: z.string().optional(),
  command: z.string().optional(),
  args: z.array(z.string()).readonly().optional(),
  cwd: z.string().optional(),
  envKeys: z.array(z.string()).readonly().optional(),
  url: z.string().optional(),
  headerKeys: z.array(z.string()).readonly().optional(),
  authMode: McpAuthModeSchema.optional(),
  authStatus: McpAuthStatusSchema.optional(),
  hasBearerToken: z.boolean().optional(),
  oauth: McpOAuthSummarySchema.optional(),
  startupTimeoutMs: z.number().int().positive().optional(),
  toolTimeoutMs: z.number().int().positive().optional(),
  enabledTools: z.array(z.string()).readonly().optional(),
  disabledTools: z.array(z.string()).readonly().optional(),
  tools: z.array(McpToolInfoSchema).readonly(),
  resourcesCount: z.number().int().nonnegative(),
  promptsCount: z.number().int().nonnegative(),
  revision: z.string().optional(),
});
export type McpServerSnapshot = z.infer<typeof McpServerSnapshotSchema>;

const SharedSaveFields = {
  id: ServerIdSchema,
  name: z.string().trim().min(1, "Enter a server name.").max(200),
  enabled: z.boolean().optional(),
  startupTimeoutMs: z.number().int().min(1_000).max(600_000).optional(),
  toolTimeoutMs: z.number().int().min(1_000).max(3_600_000).optional(),
  enabledTools: z.array(z.string().trim().min(1)).max(500).readonly().optional(),
  disabledTools: z.array(z.string().trim().min(1)).max(500).readonly().optional(),
  revision: z.string().optional(),
};

export const SaveMcpStdioServerSchema = z.object({
  ...SharedSaveFields,
  transport: z.literal("stdio"),
  command: z.string().trim().min(1, "Enter a command.").max(1024),
  args: z.array(z.string().max(4096)).max(200).readonly().optional(),
  cwd: z.string().trim().max(2048).optional(),
  env: z.record(z.string().trim().min(1), z.string().max(16384)).optional(),
  preserveEnvKeys: z.array(z.string().trim().min(1)).readonly().optional(),
});

export const SaveMcpRemoteServerSchema = z.object({
  ...SharedSaveFields,
  transport: z.enum(["http", "sse"]),
  url: McpHttpUrlSchema,
  headers: z.record(z.string().trim().min(1), z.string().max(16384)).optional(),
  preserveHeaderKeys: z.array(z.string().trim().min(1)).readonly().optional(),
  authMode: McpAuthModeSchema.optional(),
  bearerToken: z.string().trim().max(8192).optional(),
  clearBearerToken: z.boolean().optional(),
  oauth: z
    .object({
      clientId: z.string().trim().max(500).optional(),
      clientSecret: z.string().trim().max(4096).optional(),
      clearClientSecret: z.boolean().optional(),
      scopes: z.array(z.string().trim().min(1)).max(50).readonly().optional(),
      callbackPort: z.number().int().min(1024).max(65535).optional(),
    })
    .optional(),
});

export const SaveMcpServerSchema = z.discriminatedUnion("transport", [
  SaveMcpStdioServerSchema,
  SaveMcpRemoteServerSchema,
]);
export type SaveMcpServer = z.infer<typeof SaveMcpServerSchema>;

export const TestMcpServerSchema = z.discriminatedUnion("transport", [
  SaveMcpStdioServerSchema.extend({ existingId: z.string().optional() }),
  SaveMcpRemoteServerSchema.extend({ existingId: z.string().optional() }),
]);
export type TestMcpServer = z.infer<typeof TestMcpServerSchema>;

export const McpTestResultSchema = z.object({
  ok: z.boolean(),
  latencyMs: z.number().nonnegative(),
  toolCount: z.number().int().nonnegative(),
  resourceCount: z.number().int().nonnegative(),
  promptCount: z.number().int().nonnegative(),
  needsAuth: z.boolean().optional(),
  error: z.string().optional(),
});
export type McpTestResult = z.infer<typeof McpTestResultSchema>;

export const BeginMcpOAuthResultSchema = z.object({
  authUrl: z.string().optional(),
  state: z.string().optional(),
  alreadyConnected: z.boolean().optional(),
});
export type BeginMcpOAuthResult = z.infer<typeof BeginMcpOAuthResultSchema>;

export const McpReadResourceResultSchema = z.object({
  contents: z
    .array(
      z.object({
        uri: z.string(),
        mimeType: z.string().optional(),
        text: z.string().optional(),
        blob: z.string().optional(),
      }),
    )
    .readonly(),
});
export type McpReadResourceResult = z.infer<typeof McpReadResourceResultSchema>;

export const McpGetPromptResultSchema = z.object({
  description: z.string().optional(),
  messages: z
    .array(
      z.object({
        role: z.string(),
        text: z.string(),
      }),
    )
    .readonly(),
});
export type McpGetPromptResult = z.infer<typeof McpGetPromptResultSchema>;

export const McpContract = defineRpcContract("mcp", {
  list: rpc.call(z.void(), z.array(McpServerSnapshotSchema).readonly()),
  save: rpc.call(SaveMcpServerSchema, McpServerSnapshotSchema),
  remove: rpc.call(z.object({ id: z.string(), revision: z.string() }), z.void()),
  setEnabled: rpc.call(z.object({ id: z.string(), enabled: z.boolean() }), McpServerSnapshotSchema),
  connect: rpc.call(z.object({ id: z.string() }), McpServerSnapshotSchema),
  disconnect: rpc.call(z.object({ id: z.string() }), McpServerSnapshotSchema),
  reconnect: rpc.call(z.object({ id: z.string() }), McpServerSnapshotSchema),
  refreshTools: rpc.call(z.object({ id: z.string() }), z.array(McpToolInfoSchema).readonly()),
  test: rpc.call(TestMcpServerSchema, McpTestResultSchema),
  beginOAuth: rpc.call(z.object({ id: z.string() }), BeginMcpOAuthResultSchema),
  cancelOAuth: rpc.call(z.object({ id: z.string() }), z.void()),
  signOutOAuth: rpc.call(z.object({ id: z.string() }), z.void()),
  listResources: rpc.call(z.object({ id: z.string() }), z.array(McpResourceInfoSchema).readonly()),
  readResource: rpc.call(
    z.object({ id: z.string(), uri: z.string() }),
    McpReadResourceResultSchema,
  ),
  listPrompts: rpc.call(z.object({ id: z.string() }), z.array(McpPromptInfoSchema).readonly()),
  getPrompt: rpc.call(
    z.object({ id: z.string(), name: z.string(), args: z.record(z.string(), z.string()).optional() }),
    McpGetPromptResultSchema,
  ),
});

export const McpStateSyncContract = defineStateSyncContract("mcp", {
  revision: stateSync.value(z.string()),
});
