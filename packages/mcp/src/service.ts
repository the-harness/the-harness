import { createHash } from "node:crypto";
import { onServiceInit, optionalInject } from "@harness/di";
import { HookSlot } from "@harness/hooks";
import {
  AudioBlock,
  FunctionToolDeclaration,
  ImageBlock,
  TextBlock,
  ToolResultMessage,
  type ContentBlock,
  type ToolCallBlock,
  type ToolDeclaration,
} from "@harness/llm";
import { SecretStorageService } from "@harness/secret-storage";
import { SqliteService } from "@harness/sqlite";
import { configuredMcpServersTable } from "./schema.ts";
import { SyncedValueHost } from "@harness/state-sync";
import {
  ToolDefinition,
  type ToolExecutionContext,
} from "@harness/tool-call";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { TransportClient } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
  PromptListChangedNotificationSchema,
  ResourceListChangedNotificationSchema,
  ToolListChangedNotificationSchema,
} from "@modelcontextprotocol/sdk/types.js";
import {
  computed,
  onScopeDispose,
  reactive,
  watch,
  type ComputedRef,
} from "reactivity";
import { z } from "zod";
import {
  SaveMcpServerSchema,
  TestMcpServerSchema,
  type BeginMcpOAuthResult,
  type McpAuthMode,
  type McpAuthStatus,
  type McpGetPromptResult,
  type McpPromptInfo,
  type McpReadResourceResult,
  type McpResourceInfo,
  type McpResourceTemplateInfo,
  type McpServerSnapshot,
  type McpServerSource,
  type McpServerStatus,
  type McpTestResult,
  type McpToolInfo,
  type SaveMcpServer,
  type TestMcpServer,
} from "./contract.ts";
import { McpOAuthCoordinator, type McpOAuthOptions } from "./oauth.ts";

const SECRET_EXTENSION_ID = "harness.mcp";

function preserveSavedValues(
  values: Record<string, string> | undefined,
  keys: readonly string[] | undefined,
  previous: Readonly<Record<string, string>> | undefined,
): Record<string, string> | undefined {
  const retained = keys?.filter((key) => !values || !Object.hasOwn(values, key));
  if (!retained?.length) return values;
  const preserved = retained.map((key) => {
    if (!previous || !Object.hasOwn(previous, key)) {
      throw new Error(`Saved MCP value not found for key "${key}". Refresh and try again.`);
    }
    return [key, previous[key]!] as const;
  });
  return { ...Object.fromEntries(preserved), ...values };
}

function preserveSavedHeaders(
  values: Record<string, string> | undefined,
  keys: readonly string[] | undefined,
  previous: Extract<McpServerConfig, { transport: "http" | "sse" }> | undefined,
  url: string,
): Record<string, string> | undefined {
  const retainsSavedValues = keys?.some((key) => !values || !Object.hasOwn(values, key));
  if (retainsSavedValues && previous && new URL(previous.url).origin !== new URL(url).origin) {
    throw new Error("Saved HTTP headers cannot be retained for a different origin. Enter replacement values or remove the headers.");
  }
  return preserveSavedValues(values, keys, previous?.headers);
}

interface BaseMcpServerConfig {
  readonly id: string;
  readonly label: string;
  readonly source?: McpServerSource;
  readonly readonly?: boolean;
  readonly enabled?: boolean;
  readonly startupTimeoutMs?: number;
  readonly toolTimeoutMs?: number;
  readonly enabledTools?: readonly string[];
  readonly disabledTools?: readonly string[];
  readonly revision?: string;
}

export type McpServerConfig =
  | (BaseMcpServerConfig & {
      readonly transport: "stdio";
      readonly command: string;
      readonly args?: readonly string[];
      readonly cwd?: string;
      readonly env?: Record<string, string>;
    })
  | (BaseMcpServerConfig & {
      readonly transport: "http" | "sse";
      readonly url: string;
      readonly headers?: Record<string, string>;
      readonly authMode?: McpAuthMode;
      readonly bearerToken?: string;
      readonly oauth?: McpOAuthOptions;
    });

export interface McpToolCallInput {
  readonly serverId: string;
  readonly rawName: string;
  readonly qualifiedName: string;
  readonly args: Record<string, unknown>;
  readonly signal: AbortSignal;
}

// Extensible: extensions and presets can intercept MCP tool calls and server connections.
export interface McpHooks {
  readonly beforeToolCall: HookSlot<McpToolCallInput, Promise<unknown>>;
  readonly afterServerConnect: HookSlot<McpServerSnapshot>;
}

const StoredConfiguredServerSchema = z.object({
  id: z.string(),
  name: z.string(),
  transport: z.enum(["stdio", "http", "sse"]),
  enabled: z.boolean(),
  command: z.string().optional(),
  args: z.array(z.string()).readonly().optional(),
  cwd: z.string().optional(),
  env: z.record(z.string(), z.string()).optional(),
  url: z.string().optional(),
  headers: z.record(z.string(), z.string()).optional(),
  authMode: z.enum(["none", "bearer", "oauth"]).optional(),
  oauth: z
    .object({
      clientId: z.string().optional(),
      scopes: z.array(z.string()).readonly().optional(),
      callbackPort: z.number().optional(),
    })
    .optional(),
  startupTimeoutMs: z.number().optional(),
  toolTimeoutMs: z.number().optional(),
  enabledTools: z.array(z.string()).readonly().optional(),
  disabledTools: z.array(z.string()).readonly().optional(),
  revision: z.string(),
});
type StoredConfiguredServer = z.infer<typeof StoredConfiguredServerSchema>;

export function qualifyMcpToolName(serverId: string, rawName: string): string {
  const safeServer = serverId.replace(/[^a-zA-Z0-9_-]/g, "_");
  const safeTool = rawName.replace(/[^a-zA-Z0-9_-]/g, "_");
  const full = `mcp__${safeServer}__${safeTool}`;
  if (full.length <= 64) return full;
  const hash = createHash("sha256").update(`${serverId}\0${rawName}`).digest("hex").slice(0, 8);
  return `${full.slice(0, 55)}_${hash}`;
}

function normalizeInputSchema(schema?: Record<string, unknown>): Record<string, unknown> {
  if (!schema || typeof schema !== "object") {
    return { type: "object", properties: {} };
  }
  const copy: Record<string, unknown> = { ...schema };
  if (copy["type"] === undefined) {
    copy["type"] = "object";
  }
  if (copy["type"] === "object" && copy["properties"] === undefined) {
    copy["properties"] = {};
  }
  return copy;
}

function parseCallArguments(call: ToolCallBlock): Record<string, unknown> {
  if (!call.arguments.trim()) return {};
  const parsed: unknown = JSON.parse(call.arguments);
  if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
    return parsed as Record<string, unknown>;
  }
  return {};
}

function toContentBlocks(res: unknown): readonly ContentBlock[] {
  const serialized = typeof res === "string" ? res : JSON.stringify(res);
  if (res !== null && typeof res === "object" && "isError" in res && res.isError === true) {
    throw new Error(serialized);
  }
  if (res === null || typeof res !== "object") {
    return [TextBlock.create({ text: serialized })];
  }
  const obj = res as Record<string, unknown>;
  const content = Array.isArray(obj["content"]) ? obj["content"] : undefined;
  const hasMedia = content?.some(
    (item) =>
      item !== null &&
      typeof item === "object" &&
      ((item as Record<string, unknown>)["type"] === "image" ||
        (item as Record<string, unknown>)["type"] === "audio"),
  );
  if (!hasMedia) {
    return [TextBlock.create({ text: serialized })];
  }

  const blocks: ContentBlock[] = [];
  for (const item of content!) {
    if (!item || typeof item !== "object") continue;
    const part = item as Record<string, unknown>;
    const type = part["type"];
    if (type === "text" && typeof part["text"] === "string") {
      blocks.push(TextBlock.create({ text: part["text"] }));
    } else if (
      type === "image" &&
      typeof part["data"] === "string" &&
      typeof part["mimeType"] === "string"
    ) {
      blocks.push(ImageBlock.create({ data: part["data"], mimeType: part["mimeType"] }));
    } else if (
      type === "audio" &&
      typeof part["data"] === "string" &&
      typeof part["mimeType"] === "string"
    ) {
      blocks.push(AudioBlock.create({ data: part["data"], mimeType: part["mimeType"] }));
    } else {
      blocks.push(TextBlock.create({ text: JSON.stringify(part) }));
    }
  }
  return blocks.length > 0 ? blocks : [TextBlock.create({ text: serialized })];
}

class McpToolDefinition extends ToolDefinition.withFields({
  tool: z.custom<McpToolInfo>((v) => typeof v === "object" && v !== null),
  invokeTool: z.custom<
    (args: Record<string, unknown>, ctx: ToolExecutionContext) => Promise<unknown>
  >((v) => typeof v === "function"),
}) {

  override declaration(): ToolDeclaration {
    return FunctionToolDeclaration.create({
      name: this.tool.qualifiedName,
      description: this.tool.description ?? `MCP tool ${this.tool.rawName} (${this.tool.serverId})`,
      parameters: normalizeInputSchema(this.tool.inputSchema),
    });
  }

  override async invoke(call: ToolCallBlock, ctx: ToolExecutionContext): Promise<ToolResultMessage> {
    const args = parseCallArguments(call);
    const result = await this.invokeTool(args, ctx);
    return ToolResultMessage.create({
      toolCallId: call.id,
      toolName: call.name,
      content: toContentBlocks(result),
    });
  }
}

interface McpStartup {
  readonly controller: AbortController;
  readonly connected: Promise<void>;
  readonly ready: Promise<void>;
}

async function connectClient(
  transport: TransportClient,
  ms: number,
  label: string,
  signal: AbortSignal,
): Promise<Client> {
  signal.throwIfAborted();
  const client = new Client({ name: "harness", version: "0.1.0" });
  const canceled = Promise.withResolvers<never>();
  const onAbort = () => canceled.reject(signal.reason);
  signal.addEventListener("abort", onAbort, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      canceled.promise,
      client.connect(transport, { signal }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
      }),
    ]);
    return client;
  } catch (error) {
    await client.close().catch(() => {});
    throw error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
  }
}

async function waitForHandshake(startup: McpStartup, signal?: AbortSignal): Promise<void> {
  const handshake = Promise.race([startup.connected, startup.ready]);
  if (!signal) return await handshake;

  const canceled = Promise.withResolvers<never>();
  const onAbort = () => canceled.reject(signal.reason);
  signal.addEventListener("abort", onAbort, { once: true });
  if (signal.aborted) onAbort();
  try {
    await Promise.race([handshake, canceled.promise]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

function isUnauthorizedError(error: unknown): boolean {
  if (error instanceof UnauthorizedError) return true;
  if (!(error instanceof Error)) return false;
  const msg = error.message.toLowerCase();
  return msg.includes("401") || msg.includes("unauthorized") || msg.includes("oauth authorization required");
}

function isToolEnabled(config: McpServerConfig, rawName: string): boolean {
  if (config.disabledTools?.includes(rawName)) return false;
  if (config.enabledTools && config.enabledTools.length > 0) {
    return config.enabledTools.includes(rawName);
  }
  return true;
}

function buildStdioEnv(customEnv?: Record<string, string>): Record<string, string> {
  const merged: Record<string, string> = { ...getDefaultEnvironment() };
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) merged[key] = value;
  }
  if (customEnv) {
    for (const [key, value] of Object.entries(customEnv)) {
      merged[key] = value;
    }
  }
  return merged;
}

export class McpService {
  readonly hooks: McpHooks = {
    beforeToolCall: new HookSlot(),
    afterServerConnect: new HookSlot(),
  };

  private readonly sqlite = optionalInject(SqliteService);
  private readonly secrets = optionalInject(SecretStorageService);
  private readonly oauth = new McpOAuthCoordinator(this.secrets);

  private readonly configs = reactive(new Map<string, McpServerConfig>());
  private readonly statuses = reactive(new Map<string, McpServerStatus>());
  private readonly errors = reactive(new Map<string, string>());
  private readonly toolsCache = reactive(new Map<string, readonly McpToolInfo[]>());
  private readonly resourcesCache = reactive(new Map<string, readonly McpResourceInfo[]>());
  private readonly templatesCache = reactive(
    new Map<string, readonly McpResourceTemplateInfo[]>(),
  );
  private readonly promptsCache = reactive(new Map<string, readonly McpPromptInfo[]>());
  private readonly authVersion = reactive(new Map<string, number>());

  private readonly clients = new Map<string, Client>();
  private readonly startups = new Map<string, McpStartup>();
  private readonly registerTokens = new Map<string, symbol>();
  private disposal: Promise<void> | undefined;
  private readonly memorySecrets = new Map<string, string>();
  private readonly toolRefreshes = new WeakMap<
    Client,
    { running: Promise<readonly McpToolInfo[]>; queued?: Promise<readonly McpToolInfo[]> }
  >();

  readonly servers: ComputedRef<readonly McpServerConfig[]> = computed(() =>
    Array.from(this.configs.values()),
  );

  readonly snapshots: ComputedRef<readonly McpServerSnapshot[]> = computed(() =>
    Array.from(this.configs.values(), (config) => this.buildSnapshot(config)),
  );

  readonly tools: ComputedRef<readonly McpToolInfo[]> = computed(() =>
    Array.from(this.toolsCache.entries()).flatMap(([serverId, list]) => {
      const config = this.configs.get(serverId);
      if (!config || config.enabled === false) return [];
      return list.filter((tool) => tool.enabled !== false);
    }),
  );

  readonly toolDefinitions: ComputedRef<readonly ToolDefinition[]> = computed(() =>
    this.tools.value.map(
      (tool) =>
        McpToolDefinition.create({
          name: tool.qualifiedName,
          tool,
          invokeTool: (args, ctx) =>
          this.hooks.beforeToolCall.run(
            {
              serverId: tool.serverId,
              rawName: tool.rawName,
              qualifiedName: tool.qualifiedName,
              args,
              signal: ctx.abortSignal,
            },
            (input) => this.callTool(input.serverId, input.rawName, input.args, input.signal),
          ),
        }),
    ),
  );

  constructor() {
    onServiceInit(() => this.loadPersistedServers());

    watch(
      () => this.servers.value.map((s) => `${s.id}:${s.enabled !== false ? "1" : "0"}`),
      (entries, prevEntries = []) => {
        const nextMap = new Map(entries.map((e) => [e.slice(0, -2), e.endsWith(":1")]));
        const prevMap = new Map(prevEntries.map((e) => [e.slice(0, -2), e.endsWith(":1")]));

        for (const [id, enabled] of nextMap) {
          const prevEnabled = prevMap.get(id);
          if (enabled && prevEnabled !== true) {
            void this.connect(id).catch(() => {});
          } else if (!enabled && prevEnabled === true) {
            void this.disconnect(id);
          }
        }
        for (const id of prevMap.keys()) {
          if (!nextMap.has(id)) {
            void this.disconnect(id);
          }
        }
      },
      { immediate: true },
    );

    onScopeDispose(() => {
      void this.dispose();
    });
  }

  private async loadPersistedServers(): Promise<void> {
    if (!this.sqlite) return;
    await this.sqlite.ensureTable(configuredMcpServersTable);
    for (const { configuration } of await this.sqlite.read<{ configuration: string }>(
      "SELECT configuration FROM configured_mcp_servers ORDER BY rowid",
    )) {
      const stored = StoredConfiguredServerSchema.parse(JSON.parse(configuration));
      const config = this.hydrateStoredServer(stored);
      this.configs.set(config.id, config);
      this.statuses.set(config.id, config.enabled === false ? "disabled" : "disconnected");
    }
  }

  private hydrateStoredServer(stored: StoredConfiguredServer): McpServerConfig {
    const base: BaseMcpServerConfig = {
      id: stored.id,
      label: stored.name,
      source: "configured",
      readonly: false,
      enabled: stored.enabled,
      startupTimeoutMs: stored.startupTimeoutMs,
      toolTimeoutMs: stored.toolTimeoutMs,
      enabledTools: stored.enabledTools,
      disabledTools: stored.disabledTools,
      revision: stored.revision,
    };
    if (stored.transport === "stdio") {
      return {
        ...base,
        transport: "stdio",
        command: stored.command ?? "",
        args: stored.args,
        cwd: stored.cwd,
        env: stored.env,
      };
    }
    const bearerToken = this.readSecret(`bearer:${stored.id}`);
    const clientSecret = this.readSecret(`oauth-secret:${stored.id}`);
    return {
      ...base,
      transport: stored.transport,
      url: stored.url ?? "",
      headers: stored.headers,
      authMode: stored.authMode ?? "none",
      bearerToken,
      oauth: stored.oauth
        ? {
            ...stored.oauth,
            clientSecret,
          }
        : clientSecret
          ? { clientSecret }
          : undefined,
    };
  }

  private readSecret(key: string): string | undefined {
    return this.secrets?.get(SECRET_EXTENSION_ID, key) ?? this.memorySecrets.get(key);
  }

  private writeSecret(key: string, value: string | undefined): void {
    if (value) {
      this.memorySecrets.set(key, value);
      this.secrets?.store(SECRET_EXTENSION_ID, key, value);
    } else {
      this.memorySecrets.delete(key);
      this.secrets?.delete(SECRET_EXTENSION_ID, key);
    }
  }

  private buildSnapshot(config: McpServerConfig): McpServerSnapshot {
    void this.authVersion.get(config.id);
    const enabled = config.enabled !== false;
    const status: McpServerStatus = enabled
      ? (this.statuses.get(config.id) ?? "disconnected")
      : "disabled";
    const tools = this.toolsCache.get(config.id) ?? [];
    const resources = this.resourcesCache.get(config.id) ?? [];
    const prompts = this.promptsCache.get(config.id) ?? [];

    let authStatus: McpAuthStatus = "none";
    if (config.transport !== "stdio") {
      if (config.authMode === "bearer") {
        authStatus = "bearer";
      } else if (config.authMode === "oauth") {
        if (this.oauth.isPending(config.id)) {
          authStatus = "oauth_pending";
        } else if (this.oauth.hasTokens(config.id, config.url)) {
          authStatus = "oauth_connected";
        } else {
          authStatus = "oauth_needed";
        }
      }
    }

    return {
      id: config.id,
      name: config.label,
      source: config.source ?? "runtime",
      readonly: config.readonly ?? config.source !== "configured",
      transport: config.transport,
      enabled,
      status,
      error: this.errors.get(config.id),
      ...(config.transport === "stdio"
        ? {
            command: config.command,
            args: config.args,
            cwd: config.cwd,
            envKeys: config.env ? Object.keys(config.env) : undefined,
          }
        : {
            url: config.url,
            headerKeys: config.headers ? Object.keys(config.headers) : undefined,
            authMode: config.authMode ?? "none",
            authStatus,
            hasBearerToken: Boolean(config.bearerToken),
            oauth: config.oauth
              ? {
                  clientId: config.oauth.clientId,
                  hasClientSecret: Boolean(config.oauth.clientSecret),
                  scopes: config.oauth.scopes,
                  callbackPort: config.oauth.callbackPort,
                }
              : undefined,
          }),
      startupTimeoutMs: config.startupTimeoutMs,
      toolTimeoutMs: config.toolTimeoutMs,
      enabledTools: config.enabledTools,
      disabledTools: config.disabledTools,
      tools,
      resourcesCount: resources.length,
      promptsCount: prompts.length,
      revision: config.revision,
    };
  }

  registerServer(config: McpServerConfig): () => void {
    const normalized: McpServerConfig = {
      ...config,
      source: config.source ?? "runtime",
      readonly: config.readonly ?? true,
      enabled: config.enabled ?? true,
    };
    const token = Symbol(normalized.id);
    const hadPrevious = this.configs.has(normalized.id);
    this.registerTokens.set(normalized.id, token);
    this.configs.set(normalized.id, normalized);
    this.statuses.set(normalized.id, normalized.enabled === false ? "disabled" : "disconnected");
    this.errors.delete(normalized.id);
    if (hadPrevious) {
      void this.disconnect(normalized.id).then(() => {
        if (this.registerTokens.get(normalized.id) === token && normalized.enabled !== false) {
          void this.connect(normalized.id).catch(() => {});
        }
      });
    }
    return () => {
      if (this.registerTokens.get(normalized.id) === token) {
        this.unregisterServer(normalized.id);
      }
    };
  }

  unregisterServer(id: string): void {
    this.registerTokens.delete(id);
    this.oauth.cancelAuth(id);
    this.configs.delete(id);
    this.statuses.delete(id);
    this.errors.delete(id);
    void this.disconnect(id);
  }

  saveServer(input: SaveMcpServer): McpServerSnapshot {
    const parsed = SaveMcpServerSchema.parse(input);
    const existing = this.configs.get(parsed.id);
    if (parsed.revision !== undefined) {
      if (!existing || existing.source !== "configured") {
        throw new Error(`Configured MCP server not found: ${parsed.id}`);
      }
      if (existing.revision !== parsed.revision) {
        throw new Error("MCP server was modified elsewhere. Refresh and try again.");
      }
    } else if (existing) {
      throw new Error(`An MCP server with ID '${parsed.id}' already exists.`);
    }

    const revision = crypto.randomUUID();
    const enabled = parsed.enabled ?? existing?.enabled ?? true;

    let nextConfig: McpServerConfig;
    let stored: StoredConfiguredServer;

    if (parsed.transport === "stdio") {
      const env = preserveSavedValues(
        parsed.env,
        parsed.preserveEnvKeys,
        existing?.transport === "stdio" ? existing.env : undefined,
      );
      nextConfig = {
        id: parsed.id,
        label: parsed.name,
        source: "configured",
        readonly: false,
        enabled,
        transport: "stdio",
        command: parsed.command,
        args: parsed.args,
        cwd: parsed.cwd || undefined,
        env,
        startupTimeoutMs: parsed.startupTimeoutMs,
        toolTimeoutMs: parsed.toolTimeoutMs,
        enabledTools: parsed.enabledTools,
        disabledTools: parsed.disabledTools,
        revision,
      };
      stored = {
        id: parsed.id,
        name: parsed.name,
        transport: "stdio",
        enabled,
        command: parsed.command,
        args: parsed.args,
        cwd: parsed.cwd || undefined,
        env,
        startupTimeoutMs: parsed.startupTimeoutMs,
        toolTimeoutMs: parsed.toolTimeoutMs,
        enabledTools: parsed.enabledTools,
        disabledTools: parsed.disabledTools,
        revision,
      };
    } else {
      const prevRemote = existing && existing.transport !== "stdio" ? existing : undefined;
      const headers = preserveSavedHeaders(
        parsed.headers,
        parsed.preserveHeaderKeys,
        existing?.transport === parsed.transport ? prevRemote : undefined,
        parsed.url,
      );
      const authMode = parsed.authMode ?? "none";
      const nextBearer = parsed.clearBearerToken
        ? undefined
        : parsed.bearerToken || prevRemote?.bearerToken;
      const nextClientSecret = parsed.oauth?.clearClientSecret
        ? undefined
        : parsed.oauth?.clientSecret || prevRemote?.oauth?.clientSecret;

      this.writeSecret(`bearer:${parsed.id}`, authMode === "bearer" ? nextBearer : undefined);
      this.writeSecret(
        `oauth-secret:${parsed.id}`,
        authMode === "oauth" ? nextClientSecret : undefined,
      );

      const oauth: McpOAuthOptions | undefined =
        authMode === "oauth"
          ? {
              clientId: parsed.oauth?.clientId || undefined,
              clientSecret: nextClientSecret,
              scopes: parsed.oauth?.scopes,
              callbackPort: parsed.oauth?.callbackPort,
            }
          : undefined;

      nextConfig = {
        id: parsed.id,
        label: parsed.name,
        source: "configured",
        readonly: false,
        enabled,
        transport: parsed.transport,
        url: parsed.url,
        headers,
        authMode,
        bearerToken: authMode === "bearer" ? nextBearer : undefined,
        oauth,
        startupTimeoutMs: parsed.startupTimeoutMs,
        toolTimeoutMs: parsed.toolTimeoutMs,
        enabledTools: parsed.enabledTools,
        disabledTools: parsed.disabledTools,
        revision,
      };
      stored = {
        id: parsed.id,
        name: parsed.name,
        transport: parsed.transport,
        enabled,
        url: parsed.url,
        headers,
        authMode,
        oauth: oauth
          ? {
              clientId: oauth.clientId,
              scopes: oauth.scopes,
              callbackPort: oauth.callbackPort,
            }
          : undefined,
        startupTimeoutMs: parsed.startupTimeoutMs,
        toolTimeoutMs: parsed.toolTimeoutMs,
        enabledTools: parsed.enabledTools,
        disabledTools: parsed.disabledTools,
        revision,
      };
    }

    if (this.sqlite) {
      this.sqlite.write(`INSERT INTO configured_mcp_servers (id, configuration) VALUES (?, ?)
           ON CONFLICT (id) DO UPDATE SET configuration = excluded.configuration`,
          parsed.id,
          JSON.stringify(stored),);
    }

    this.configs.set(parsed.id, nextConfig);
    this.errors.delete(parsed.id);
    if (existing) {
      void this.reconnect(parsed.id).catch(() => {});
    } else if (enabled) {
      this.statuses.set(parsed.id, "disconnected");
      void this.connect(parsed.id).catch(() => {});
    } else {
      this.statuses.set(parsed.id, "disabled");
    }

    return this.buildSnapshot(nextConfig);
  }

  removeServer(id: string, revision: string): void {
    const existing = this.configs.get(id);
    if (!existing || existing.source !== "configured") {
      throw new Error(`Configured MCP server not found: ${id}`);
    }
    if (existing.revision !== revision) {
      throw new Error("MCP server was modified elsewhere. Refresh and try again.");
    }
    if (this.sqlite) {
      this.sqlite.write("DELETE FROM configured_mcp_servers WHERE id = ?", id);
    }
    this.writeSecret(`bearer:${id}`, undefined);
    this.writeSecret(`oauth-secret:${id}`, undefined);
    if (existing.transport !== "stdio") {
      this.oauth.clearAll(id, existing.url);
    }
    this.unregisterServer(id);
  }

  async setEnabled(id: string, enabled: boolean): Promise<McpServerSnapshot> {
    const config = this.configs.get(id);
    if (!config) throw new Error(`MCP server not found: ${id}`);
    const nextConfig: McpServerConfig = {
      ...config,
      enabled,
      ...(config.source === "configured" ? { revision: crypto.randomUUID() } : {}),
    };
    if (config.source === "configured" && this.sqlite) {
      const stored: StoredConfiguredServer =
        nextConfig.transport === "stdio"
          ? {
              id: nextConfig.id,
              name: nextConfig.label,
              transport: "stdio",
              enabled,
              command: nextConfig.command,
              args: nextConfig.args,
              cwd: nextConfig.cwd,
              env: nextConfig.env,
              startupTimeoutMs: nextConfig.startupTimeoutMs,
              toolTimeoutMs: nextConfig.toolTimeoutMs,
              enabledTools: nextConfig.enabledTools,
              disabledTools: nextConfig.disabledTools,
              revision: nextConfig.revision!,
            }
          : {
              id: nextConfig.id,
              name: nextConfig.label,
              transport: nextConfig.transport,
              enabled,
              url: nextConfig.url,
              headers: nextConfig.headers,
              authMode: nextConfig.authMode,
              oauth: nextConfig.oauth
                ? {
                    clientId: nextConfig.oauth.clientId,
                    scopes: nextConfig.oauth.scopes,
                    callbackPort: nextConfig.oauth.callbackPort,
                  }
                : undefined,
              startupTimeoutMs: nextConfig.startupTimeoutMs,
              toolTimeoutMs: nextConfig.toolTimeoutMs,
              enabledTools: nextConfig.enabledTools,
              disabledTools: nextConfig.disabledTools,
              revision: nextConfig.revision!,
            };
      this.sqlite.write(`INSERT INTO configured_mcp_servers (id, configuration) VALUES (?, ?)
           ON CONFLICT (id) DO UPDATE SET configuration = excluded.configuration`,
          id,
          JSON.stringify(stored),);
    }

    this.configs.set(id, nextConfig);
    if (enabled) {
      await this.connect(id).catch(() => {});
    } else {
      await this.disconnect(id);
      this.statuses.set(id, "disabled");
    }
    return this.buildSnapshot(nextConfig);
  }

  getStatus(id: string): McpServerStatus {
    const config = this.configs.get(id);
    if (config && config.enabled === false) return "disabled";
    return this.statuses.get(id) ?? "disconnected";
  }

  getSnapshot(id: string): McpServerSnapshot | undefined {
    const config = this.configs.get(id);
    return config ? this.buildSnapshot(config) : undefined;
  }

  async connect(serverId: string): Promise<void> {
    if (this.clients.has(serverId)) return;
    const inflight = this.startups.get(serverId);
    if (inflight) return inflight.ready;

    const config = this.configs.get(serverId);
    if (!config) throw new Error(`MCP server not registered: ${serverId}`);
    if (config.enabled === false) {
      this.statuses.set(serverId, "disabled");
      return;
    }

    const token = this.registerTokens.get(serverId);
    const controller = new AbortController();
    const connected = Promise.withResolvers<void>();
    const startupTimeout = config.startupTimeoutMs ?? 30_000;

    this.statuses.set(serverId, "connecting");
    this.errors.delete(serverId);

    const ready = (async () => {
      let establishedClient: Client | undefined;
      try {
        const client = await this.createConnectedClient(config, startupTimeout, controller.signal);
        if (
          controller.signal.aborted ||
          this.clients.has(serverId) ||
          this.registerTokens.get(serverId) !== token
        ) {
          await client.close().catch(() => {});
          controller.signal.throwIfAborted();
          return;
        }
        client.onclose = () => {
          if (this.clients.get(serverId) === client) {
            void this.disconnect(serverId);
          }
        };
        client.setNotificationHandler(ToolListChangedNotificationSchema, async () => {
          if (this.clients.get(serverId) === client) {
            await this.refreshTools(serverId);
          }
        });
        const caps = client.getServerCapabilities();
        if (caps?.resources) {
          client.setNotificationHandler(ResourceListChangedNotificationSchema, async () => {
            if (this.clients.get(serverId) === client) {
              await this.refreshResources(serverId);
            }
          });
        }
        if (caps?.prompts) {
          client.setNotificationHandler(PromptListChangedNotificationSchema, async () => {
            if (this.clients.get(serverId) === client) {
              await this.refreshPrompts(serverId);
            }
          });
        }
        this.clients.set(serverId, client);
        establishedClient = client;
        this.statuses.set(serverId, "connected");
        connected.resolve();
        await Promise.all([
          this.refreshTools(serverId),
          caps?.resources ? this.refreshResources(serverId) : Promise.resolve(),
          caps?.prompts ? this.refreshPrompts(serverId) : Promise.resolve(),
        ]);
        const latestConfig = this.configs.get(serverId);
        if (latestConfig && this.clients.get(serverId) === client) {
          this.hooks.afterServerConnect.run(this.buildSnapshot(latestConfig));
        }
      } catch (error) {
        connected.reject(error);
        void connected.promise.catch(() => {});
        if (
          this.registerTokens.get(serverId) === token &&
          (!this.clients.has(serverId) || this.clients.get(serverId) === establishedClient)
        ) {
          if (controller.signal.aborted && this.configs.has(serverId)) {
            this.statuses.set(serverId, config.enabled === false ? "disabled" : "disconnected");
          } else if (this.configs.has(serverId)) {
            const message = error instanceof Error ? error.message : String(error);
            this.errors.set(serverId, message);
            this.statuses.set(serverId, isUnauthorizedError(error) ? "needs_auth" : "failed");
          }
        }
        throw error;
      } finally {
        if (this.startups.get(serverId)?.controller === controller) {
          this.startups.delete(serverId);
        }
      }
    })();

    this.startups.set(serverId, {
      controller,
      connected: connected.promise,
      ready,
    });
    return ready;
  }

  async disconnect(serverId: string): Promise<void> {
    const startup = this.startups.get(serverId);
    if (startup) {
      this.startups.delete(serverId);
      startup.controller.abort(new DOMException("MCP server disconnected", "AbortError"));
    }
    const client = this.clients.get(serverId);
    this.clients.delete(serverId);
    this.toolsCache.delete(serverId);
    this.resourcesCache.delete(serverId);
    this.templatesCache.delete(serverId);
    this.promptsCache.delete(serverId);
    const config = this.configs.get(serverId);
    if (config) {
      this.statuses.set(serverId, config.enabled === false ? "disabled" : "disconnected");
    }
    await Promise.all([
      client?.close().catch(() => {}),
      startup?.ready.catch(() => {}),
    ]);
  }

  async reconnect(serverId: string): Promise<void> {
    await this.disconnect(serverId);
    await this.connect(serverId);
  }

  readonly revisionHost: SyncedValueHost<string> = new SyncedValueHost(
    computed(() =>
      this.snapshots.value
        .map(
          (s) =>
            `${s.id}:${s.revision ?? ""}:${s.status}:${s.enabled}:${s.authStatus ?? ""}:${s.tools.length}:${s.resourcesCount}:${s.promptsCount}:${s.error ?? ""}`,
        )
        .join("|"),
    ),
  );

  private requireSnapshot(id: string): McpServerSnapshot {
    const snap = this.getSnapshot(id);
    if (!snap) throw new Error(`MCP server not found: ${id}`);
    return snap;
  }

  async connectAndSnapshot(id: string): Promise<McpServerSnapshot> {
    await this.connect(id).catch(() => {});
    return this.requireSnapshot(id);
  }

  async disconnectAndSnapshot(id: string): Promise<McpServerSnapshot> {
    await this.disconnect(id);
    return this.requireSnapshot(id);
  }

  async reconnectAndSnapshot(id: string): Promise<McpServerSnapshot> {
    await this.reconnect(id).catch(() => {});
    return this.requireSnapshot(id);
  }

  private async createConnectedClient(
    config: McpServerConfig,
    startupTimeoutMs: number,
    signal: AbortSignal = new AbortController().signal,
  ): Promise<Client> {
    if (config.transport === "stdio") {
      const transport = new StdioClientTransport({
        command: config.command,
        args: [...(config.args ?? [])],
        env: buildStdioEnv(config.env),
        cwd: config.cwd,
        stderr: "pipe",
      });
      let stderrTail = "";
      transport.stderr?.on("data", (chunk: Buffer | string) => {
        stderrTail = (stderrTail + String(chunk)).slice(-4096);
      });
      try {
        return await connectClient(transport, startupTimeoutMs, `MCP connect(${config.id})`, signal);
      } catch (error) {
        const detail = stderrTail.trim();
        if (detail && error instanceof Error) {
          throw new Error(`${error.message}\n${detail}`);
        }
        throw error;
      }
    }

    const url = new URL(config.url);
    if (config.authMode === "oauth" && !this.oauth.hasTokens(config.id, config.url)) {
      throw new UnauthorizedError("OAuth authorization required");
    }
    const headers: Record<string, string> = { ...(config.headers ?? {}) };
    if (config.authMode === "bearer" && config.bearerToken) {
      headers["Authorization"] = `Bearer ${config.bearerToken}`;
    }
    const authProvider =
      config.authMode === "oauth"
        ? this.oauth.createPassiveProvider(config.id, config.url, config.oauth)
        : undefined;
    const requestInit = Object.keys(headers).length > 0 ? { headers } : undefined;

    if (config.transport === "sse") {
      const sseTransport = new SSEClientTransport(url, { requestInit, authProvider });
      return await connectClient(
        sseTransport,
        startupTimeoutMs,
        `MCP SSE connect(${config.id})`,
        signal,
      );
    }

    try {
      const httpTransport = new StreamableHTTPClientTransport(url, {
        requestInit,
        authProvider,
      });
      return await connectClient(
        httpTransport,
        startupTimeoutMs,
        `MCP connect(${config.id})`,
        signal,
      );
    } catch (error) {
      if (isUnauthorizedError(error) || signal.aborted) {
        throw error;
      }
      const sseTransport = new SSEClientTransport(url, { requestInit, authProvider });
      return await connectClient(
        sseTransport,
        startupTimeoutMs,
        `MCP SSE connect(${config.id})`,
        signal,
      );
    }
  }

  async testConnection(input: TestMcpServer): Promise<McpTestResult> {
    const parsed = TestMcpServerSchema.parse(input);
    const start = Date.now();
    const existing = parsed.existingId ? this.configs.get(parsed.existingId) : undefined;
    const keysToPreserve = parsed.transport === "stdio" ? parsed.preserveEnvKeys : parsed.preserveHeaderKeys;
    if (keysToPreserve?.length && (
      !existing || existing.source !== "configured" || !parsed.revision || existing.id !== parsed.id ||
      existing.revision !== parsed.revision
    )) {
      throw new Error("Saved MCP values require the same configured server and revision. Refresh and try again.");
    }
    const timeout = parsed.startupTimeoutMs ?? 15_000;

    let tempConfig: McpServerConfig;
    if (parsed.transport === "stdio") {
      tempConfig = {
        id: "__test__",
        label: parsed.name,
        transport: "stdio",
        command: parsed.command,
        args: parsed.args,
        cwd: parsed.cwd || undefined,
        env: preserveSavedValues(
          parsed.env,
          parsed.preserveEnvKeys,
          existing?.transport === "stdio" ? existing.env : undefined,
        ),
        startupTimeoutMs: timeout,
      };
    } else {
      const prevRemote = existing && existing.transport !== "stdio" ? existing : undefined;
      const bearerToken = parsed.clearBearerToken
        ? undefined
        : parsed.bearerToken || prevRemote?.bearerToken;
      tempConfig = {
        id: parsed.existingId ?? "__test__",
        label: parsed.name,
        transport: parsed.transport,
        url: parsed.url,
        headers: preserveSavedHeaders(
          parsed.headers,
          parsed.preserveHeaderKeys,
          existing?.transport === parsed.transport ? prevRemote : undefined,
          parsed.url,
        ),
        authMode: parsed.authMode ?? "none",
        bearerToken,
        oauth: parsed.oauth
          ? {
              clientId: parsed.oauth.clientId,
              clientSecret: parsed.oauth.clearClientSecret
                ? undefined
                : parsed.oauth.clientSecret || prevRemote?.oauth?.clientSecret,
              scopes: parsed.oauth.scopes,
              callbackPort: parsed.oauth.callbackPort,
            }
          : prevRemote?.oauth,
        startupTimeoutMs: timeout,
      };
    }

    let client: Client | undefined;
    try {
      client = await this.createConnectedClient(tempConfig, timeout);
      const caps = client.getServerCapabilities();
      const [toolsRes, resourcesRes, promptsRes] = await Promise.all([
        this.listAllTools(client).catch(() => []),
        caps?.resources ? client.listResources().catch(() => ({ resources: [] })) : { resources: [] },
        caps?.prompts ? client.listPrompts().catch(() => ({ prompts: [] })) : { prompts: [] },
      ]);
      return {
        ok: true,
        latencyMs: Date.now() - start,
        toolCount: toolsRes?.length ?? 0,
        resourceCount: resourcesRes.resources?.length ?? 0,
        promptCount: promptsRes.prompts?.length ?? 0,
      };
    } catch (error) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        toolCount: 0,
        resourceCount: 0,
        promptCount: 0,
        needsAuth: isUnauthorizedError(error),
        error: error instanceof Error ? error.message : String(error),
      };
    } finally {
      await client?.close().catch(() => {});
    }
  }

  async beginOAuth(serverId: string): Promise<BeginMcpOAuthResult> {
    const config = this.configs.get(serverId);
    if (!config || config.transport === "stdio") {
      throw new Error(`OAuth is only supported for remote MCP servers: ${serverId}`);
    }
    const bump = () => {
      this.authVersion.set(serverId, (this.authVersion.get(serverId) ?? 0) + 1);
    };
    return this.oauth.beginInteractiveAuth(serverId, config.url, config.oauth, {
      onStateChange: bump,
      onAuthorized: () => {
        bump();
        this.errors.delete(serverId);
        void this.reconnect(serverId).catch(() => {});
      },
      onFailed: (err) => {
        bump();
        this.errors.set(serverId, err.message);
        this.statuses.set(serverId, "needs_auth");
      },
    });
  }

  cancelOAuth(serverId: string): void {
    this.oauth.cancelAuth(serverId);
    this.authVersion.set(serverId, (this.authVersion.get(serverId) ?? 0) + 1);
  }

  async signOutOAuth(serverId: string): Promise<void> {
    const config = this.configs.get(serverId);
    if (!config || config.transport === "stdio") return;
    this.oauth.signOut(serverId, config.url);
    this.authVersion.set(serverId, (this.authVersion.get(serverId) ?? 0) + 1);
    await this.disconnect(serverId);
    if (config.enabled !== false && config.authMode === "oauth") {
      this.statuses.set(serverId, "needs_auth");
    }
  }

  async refreshTools(serverId: string): Promise<readonly McpToolInfo[]> {
    const client = this.clients.get(serverId);
    if (!client) return [];
    const current = this.toolRefreshes.get(client);
    if (current) {
      const refresh = () =>
        this.clients.get(serverId) === client ? this.refreshTools(serverId) : [];
      current.queued ??= current.running.then(refresh, refresh);
      return current.queued;
    }

    const running = this.refreshClientTools(serverId, client).finally(() => {
      this.toolRefreshes.delete(client);
    });
    this.toolRefreshes.set(client, { running });
    return running;
  }

  private async listAllTools(client: Client, serverId?: string) {
    const tools: Awaited<ReturnType<Client["listTools"]>>["tools"] = [];
    let cursor: string | undefined;
    const seenCursors = new Set<string>();
    while (true) {
      if (serverId !== undefined && this.clients.get(serverId) !== client) {
        return undefined;
      }
      const res = await client.listTools(cursor === undefined ? undefined : { cursor });
      if (serverId !== undefined && this.clients.get(serverId) !== client) {
        return undefined;
      }
      if (res.tools) {
        tools.push(...res.tools);
      }
      if (!res.nextCursor) {
        return tools;
      }
      if (seenCursors.has(res.nextCursor)) {
        throw new Error(`MCP tools/list returned duplicate cursor: ${res.nextCursor}`);
      }
      seenCursors.add(res.nextCursor);
      cursor = res.nextCursor;
    }
  }

  private async refreshClientTools(
    serverId: string,
    client: Client,
  ): Promise<readonly McpToolInfo[]> {
    const rawTools = await this.listAllTools(client, serverId);
    if (rawTools === undefined || this.clients.get(serverId) !== client) return [];
    const config = this.configs.get(serverId);
    const list: McpToolInfo[] = rawTools.map((t) => ({
      serverId,
      rawName: t.name,
      qualifiedName: qualifyMcpToolName(serverId, t.name),
      description: t.description,
      inputSchema: t.inputSchema as Record<string, unknown> | undefined,
      enabled: config ? isToolEnabled(config, t.name) : true,
    }));
    this.toolsCache.set(serverId, list);
    return list;
  }

  private async refreshResources(serverId: string): Promise<void> {
    const client = this.clients.get(serverId);
    if (!client) return;
    const [res, tmpl] = await Promise.all([
      client.listResources().catch(() => ({ resources: [] })),
      client.listResourceTemplates().catch(() => ({ resourceTemplates: [] })),
    ]);
    if (this.clients.get(serverId) !== client) return;
    this.resourcesCache.set(
      serverId,
      (res.resources ?? []).map((r) => ({
        serverId,
        uri: r.uri,
        name: r.name,
        description: r.description,
        mimeType: r.mimeType,
      })),
    );
    this.templatesCache.set(
      serverId,
      (tmpl.resourceTemplates ?? []).map((t) => ({
        serverId,
        uriTemplate: t.uriTemplate,
        name: t.name,
        description: t.description,
        mimeType: t.mimeType,
      })),
    );
  }

  private async refreshPrompts(serverId: string): Promise<void> {
    const client = this.clients.get(serverId);
    if (!client) return;
    const res = await client.listPrompts().catch(() => ({ prompts: [] }));
    if (this.clients.get(serverId) !== client) return;
    this.promptsCache.set(
      serverId,
      (res.prompts ?? []).map((p) => ({
        serverId,
        name: p.name,
        description: p.description,
        arguments: p.arguments?.map((a) => ({
          name: a.name,
          description: a.description,
          required: a.required,
        })),
      })),
    );
  }

  async listTools(serverId: string): Promise<readonly McpToolInfo[]> {
    if (!this.clients.has(serverId)) {
      await this.connect(serverId);
    }
    return this.toolsCache.get(serverId) ?? [];
  }

  async listResources(serverId: string): Promise<readonly McpResourceInfo[]> {
    if (!this.clients.has(serverId)) {
      await this.connect(serverId);
    }
    return this.resourcesCache.get(serverId) ?? [];
  }

  async readResource(serverId: string, uri: string): Promise<McpReadResourceResult> {
    if (!this.clients.has(serverId)) {
      await this.connect(serverId);
    }
    const client = this.clients.get(serverId)!;
    const res = await client.readResource({ uri });
    return {
      contents: res.contents.map((item) => ({
        uri: item.uri,
        mimeType: item.mimeType,
        text: "text" in item && typeof item.text === "string" ? item.text : undefined,
        blob: "blob" in item && typeof item.blob === "string" ? item.blob : undefined,
      })),
    };
  }

  async listPrompts(serverId: string): Promise<readonly McpPromptInfo[]> {
    if (!this.clients.has(serverId)) {
      await this.connect(serverId);
    }
    return this.promptsCache.get(serverId) ?? [];
  }

  async getPrompt(
    serverId: string,
    name: string,
    args?: Record<string, string>,
  ): Promise<McpGetPromptResult> {
    if (!this.clients.has(serverId)) {
      await this.connect(serverId);
    }
    const client = this.clients.get(serverId)!;
    const res = await client.getPrompt({ name, arguments: args });
    return {
      description: res.description,
      messages: res.messages.map((m) => ({
        role: m.role,
        text:
          m.content.type === "text"
            ? m.content.text
            : JSON.stringify(m.content),
      })),
    };
  }

  async callTool(
    serverId: string,
    rawName: string,
    args?: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    signal?.throwIfAborted();
    if (!this.clients.has(serverId)) {
      const ready = this.connect(serverId);
      void ready.catch(() => {});
      const startup = this.startups.get(serverId);
      if (startup) {
        await waitForHandshake(startup, signal);
      } else {
        await ready;
      }
    }
    const client = this.clients.get(serverId);
    if (!client) throw new Error(`MCP server not connected: ${serverId}`);
    const timeoutMs = this.configs.get(serverId)?.toolTimeoutMs ?? 60_000;
    try {
      return await client.callTool({ name: rawName, arguments: args ?? {} }, undefined, {
        signal,
        timeout: timeoutMs,
      });
    } catch (error) {
      if (isUnauthorizedError(error) && this.clients.get(serverId) === client) {
        this.errors.set(serverId, error instanceof Error ? error.message : String(error));
        this.statuses.set(serverId, "needs_auth");
      }
      throw error;
    }
  }

  async dispose(): Promise<void> {
    if (this.disposal) return this.disposal;
    this.disposal = (async () => {
      this.oauth.dispose();
      const ids = new Set([...this.clients.keys(), ...this.startups.keys()]);
      await Promise.all(Array.from(ids).map((id) => this.disconnect(id)));
      this.configs.clear();
      this.registerTokens.clear();
      this.statuses.clear();
      this.errors.clear();
      this.toolsCache.clear();
      this.resourcesCache.clear();
      this.templatesCache.clear();
      this.promptsCache.clear();
    })();
    return this.disposal;
  }
}
