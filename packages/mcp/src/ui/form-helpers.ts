import type { McpAuthMode, McpServerSnapshot } from "../contract.ts";
import { z } from "zod";

const JsonValueTypesSchema = z.object({
  name: z.string().optional(),
  command: z.string().optional(),
  url: z.string().optional(),
  cwd: z.string().optional(),
  enabled: z.boolean().optional(),
  disabled: z.boolean().optional(),
  type: z.enum(["stdio", "http", "sse", "streamable-http"]).optional(),
  transport: z.enum(["stdio", "http", "sse", "streamable-http"]).optional(),
  authMode: z.enum(["none", "bearer", "oauth"]).optional(),
  bearerToken: z.string().optional(),
  clearBearerToken: z.boolean().optional(),
  startupTimeoutMs: z.number().optional(),
  toolTimeoutMs: z.number().optional(),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  headers: z.record(z.string(), z.string()).optional(),
  enabledTools: z.array(z.string()).optional(),
  disabledTools: z.array(z.string()).optional(),
  preserveEnvKeys: z.array(z.string()).optional(),
  preserveHeaderKeys: z.array(z.string()).optional(),
  oauth: z.object({
    clientId: z.string().optional(),
    clientSecret: z.string().optional(),
    clearClientSecret: z.boolean().optional(),
    scopes: z.array(z.string()).optional(),
    callbackPort: z.number().optional(),
  }).optional(),
});

export interface McpKeyValueRow {
  key: string;
  value: string;
  reveal?: boolean;
  savedKey?: string;
}

export interface McpFormDraft {
  id: string;
  name: string;
  enabled: boolean;
  transport: "stdio" | "http" | "sse";
  command: string;
  argsText: string;
  cwd: string;
  envRows: McpKeyValueRow[];
  url: string;
  authMode: McpAuthMode;
  bearerToken: string;
  clearBearerToken: boolean;
  headerRows: McpKeyValueRow[];
  oauthClientId: string;
  oauthClientSecret: string;
  clearOAuthSecret: boolean;
  oauthScopesText: string;
  oauthCallbackPort: string;
  startupTimeoutMs: string;
  toolTimeoutMs: string;
  enabledToolsText: string;
  disabledToolsText: string;
}

const SENSITIVE_KEY_RE = /(?:token|secret|key|password|passwd|auth|credential|cookie)/i;

export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_RE.test(key.trim());
}

function tokenizeCommandLine(raw: string): string[] {
  const tokens: string[] = [];
  let word = "";
  let hasWord = false;
  const segments = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)'|((?:\\["'\\]|[^\s"'])+)|(\s+)|(["'])/g;
  for (const match of raw.matchAll(segments)) {
    if (match[5]) throw new Error("Close the quoted argument before continuing.");
    if (match[4]) {
      if (hasWord) tokens.push(word);
      word = "";
      hasWord = false;
      continue;
    }
    word += (match[1] ?? match[2] ?? match[3] ?? "").replace(/\\(["'\\])/g, "$1");
    hasWord = true;
  }
  if (hasWord) tokens.push(word);
  return tokens;
}

export function splitCommandLine(raw: string): { command: string; args: string[] } | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const tokens = tokenizeCommandLine(trimmed);
  if (tokens.length < 2) return undefined;
  return { command: tokens[0]!, args: tokens.slice(1) };
}

export function formatArgsInput(args: readonly string[] | undefined): string {
  if (!args || args.length === 0) return "";
  if (args.some((arg) => arg.length === 0 || /[\s'"\\]/.test(arg) || arg.startsWith("["))) {
    return JSON.stringify(args);
  }
  return args.join(" ");
}

export function parseArgsInput(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed) && parsed.every((item) => typeof item === "string")) {
        return parsed;
      }
    } catch {
      throw new Error("Arguments must be a JSON array of strings.");
    }
    throw new Error("Arguments must be a JSON array of strings.");
  }
  return tokenizeCommandLine(trimmed);
}

export function createDraftFromServer(server?: McpServerSnapshot): McpFormDraft {
  return {
    id: server?.id ?? crypto.randomUUID(),
    name: server?.name ?? "",
    enabled: server?.enabled ?? true,
    transport: server?.transport ?? "stdio",
    command: server?.command ?? "",
    argsText: formatArgsInput(server?.args),
    cwd: server?.cwd ?? "",
    envRows: server?.envKeys?.map((key) => ({ key, value: "", savedKey: key })) ?? [],
    url: server?.url ?? "",
    authMode: server?.authMode ?? "none",
    bearerToken: "",
    clearBearerToken: false,
    headerRows: server?.headerKeys?.map((key) => ({ key, value: "", savedKey: key })) ?? [],
    oauthClientId: server?.oauth?.clientId ?? "",
    oauthClientSecret: "",
    clearOAuthSecret: false,
    oauthScopesText: server?.oauth?.scopes?.join(" ") ?? "",
    oauthCallbackPort:
      server?.oauth?.callbackPort !== undefined ? String(server.oauth.callbackPort) : "",
    startupTimeoutMs:
      server?.startupTimeoutMs !== undefined ? String(server.startupTimeoutMs) : "",
    toolTimeoutMs: server?.toolTimeoutMs !== undefined ? String(server.toolTimeoutMs) : "",
    enabledToolsText: server?.enabledTools?.join(", ") ?? "",
    disabledToolsText: server?.disabledTools?.join(", ") ?? "",
  };
}

export function draftToJsonSnippet(draft: McpFormDraft): string {
  const key = draft.name.trim() || draft.id || "my-mcp-server";
  const entry: Record<string, unknown> = {};
  if (!draft.enabled) entry["disabled"] = true;
  if (draft.startupTimeoutMs.trim()) entry["startupTimeoutMs"] = Number(draft.startupTimeoutMs);
  if (draft.toolTimeoutMs.trim()) entry["toolTimeoutMs"] = Number(draft.toolTimeoutMs);
  for (const [key, text] of [["enabledTools", draft.enabledToolsText], ["disabledTools", draft.disabledToolsText]] as const) {
    const tools = text.split(",").map((tool) => tool.trim()).filter(Boolean);
    if (tools.length) entry[key] = tools;
  }

  if (draft.transport === "stdio") {
    entry["command"] = draft.command.trim();
    const args = parseArgsInput(draft.argsText);
    if (args.length > 0) entry["args"] = args;
    if (draft.cwd.trim()) entry["cwd"] = draft.cwd.trim();
    const envEntries = draft.envRows
      .filter((r) => r.key.trim() && r.savedKey !== r.key.trim())
      .map((r) => [r.key.trim(), r.value] as const);
    if (envEntries.length > 0) entry["env"] = Object.fromEntries(envEntries);
    const preserved = draft.envRows.filter((r) => r.savedKey === r.key.trim()).map((r) => r.key.trim());
    if (preserved.length > 0) entry["preserveEnvKeys"] = preserved;
  } else {
    entry["type"] = draft.transport;
    entry["url"] = draft.url.trim();
    const headerEntries = draft.headerRows
      .filter((r) => r.key.trim() && r.savedKey !== r.key.trim())
      .map((r) => [r.key.trim(), r.value] as const);
    if (headerEntries.length > 0) entry["headers"] = Object.fromEntries(headerEntries);
    const preserved = draft.headerRows.filter((r) => r.savedKey === r.key.trim()).map((r) => r.key.trim());
    if (preserved.length > 0) entry["preserveHeaderKeys"] = preserved;
    entry["authMode"] = draft.authMode;
    if (draft.bearerToken.trim()) entry["bearerToken"] = draft.bearerToken.trim();
    if (draft.clearBearerToken) entry["clearBearerToken"] = true;
    if (draft.authMode === "oauth") {
      const oauth: Record<string, unknown> = {};
      if (draft.oauthClientId.trim()) oauth["clientId"] = draft.oauthClientId.trim();
      if (draft.oauthClientSecret.trim()) oauth["clientSecret"] = draft.oauthClientSecret.trim();
      if (draft.clearOAuthSecret) oauth["clearClientSecret"] = true;
      const scopes = draft.oauthScopesText.trim().split(/\s+/).filter(Boolean);
      if (scopes.length > 0) oauth["scopes"] = scopes;
      if (draft.oauthCallbackPort.trim()) {
        oauth["callbackPort"] = Number(draft.oauthCallbackPort.trim());
      }
      entry["oauth"] = oauth;
    }
  }

  return JSON.stringify({ mcpServers: { [key]: entry } }, null, 2);
}

export function jsonSnippetToDraft(
  raw: string,
  base: McpFormDraft,
): { readonly ok: true; readonly draft: McpFormDraft } | { readonly ok: false; readonly error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (cause) {
    return {
      ok: false,
      error: cause instanceof Error ? `Invalid JSON: ${cause.message}` : "Invalid JSON",
    };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "JSON must be an object." };
  }

  const obj = parsed as Record<string, unknown>;
  let entryName: string | undefined;
  let entryObj: Record<string, unknown> | undefined;

  const container =
    (obj["mcpServers"] && typeof obj["mcpServers"] === "object" && !Array.isArray(obj["mcpServers"])
      ? (obj["mcpServers"] as Record<string, unknown>)
      : undefined) ??
    (obj["servers"] && typeof obj["servers"] === "object" && !Array.isArray(obj["servers"])
      ? (obj["servers"] as Record<string, unknown>)
      : undefined);

  if (container) {
    const keys = Object.keys(container);
    if (keys.length === 0) return { ok: false, error: "No server entry found in JSON." };
    if (keys.length > 1) {
      return { ok: false, error: "Only one server can be edited at a time in Form mode." };
    }
    entryName = keys[0]!;
    const rawEntry = container[entryName];
    if (!rawEntry || typeof rawEntry !== "object" || Array.isArray(rawEntry)) {
      return { ok: false, error: "Server entry must be an object." };
    }
    entryObj = rawEntry as Record<string, unknown>;
  } else if ("command" in obj || "url" in obj) {
    entryObj = obj;
  } else {
    const keys = Object.keys(obj);
    if (keys.length === 1 && obj[keys[0]!] && typeof obj[keys[0]!] === "object") {
      entryName = keys[0]!;
      entryObj = obj[entryName] as Record<string, unknown>;
    } else {
      return { ok: false, error: "Expected { mcpServers: { name: ... } } or a server config object." };
    }
  }

  const values = JsonValueTypesSchema.safeParse(entryObj);
  if (!values.success) {
    const issue = values.error.issues[0]!;
    return { ok: false, error: `Invalid ${issue.path.join(".")}: ${issue.message}` };
  }

  const next: McpFormDraft = {
    ...base,
    name: entryName ?? values.data.name ?? base.name,
    enabled:
      typeof entryObj["enabled"] === "boolean"
        ? entryObj["enabled"]
        : typeof entryObj["disabled"] === "boolean"
          ? !entryObj["disabled"]
          : base.enabled,
  };

  next.startupTimeoutMs = entryObj["startupTimeoutMs"] === undefined ? "" : String(entryObj["startupTimeoutMs"]);
  next.toolTimeoutMs = entryObj["toolTimeoutMs"] === undefined ? "" : String(entryObj["toolTimeoutMs"]);
  next.enabledToolsText = Array.isArray(entryObj["enabledTools"]) ? entryObj["enabledTools"].join(", ") : "";
  next.disabledToolsText = Array.isArray(entryObj["disabledTools"]) ? entryObj["disabledTools"].join(", ") : "";

  const rawType = entryObj["transport"] ?? entryObj["type"];
  const isRemote =
    rawType === "http" ||
    rawType === "sse" ||
    rawType === "streamable-http" ||
    (typeof entryObj["url"] === "string" && !entryObj["command"]);

  if (isRemote) {
    next.transport = rawType === "sse" ? "sse" : "http";
    next.url = typeof entryObj["url"] === "string" ? entryObj["url"] : "";
    next.headerRows = [];
    if (entryObj["headers"] && typeof entryObj["headers"] === "object" && !Array.isArray(entryObj["headers"])) {
      next.headerRows = Object.entries(entryObj["headers"] as Record<string, unknown>).map(
        ([k, v]) => ({ key: k, value: String(v ?? "") }),
      );
    }
    if (Array.isArray(entryObj["preserveHeaderKeys"])) {
      next.headerRows.push(...entryObj["preserveHeaderKeys"]
        .filter((key): key is string => typeof key === "string")
        .filter((key) => !next.headerRows.some((row) => row.key.trim() === key.trim()))
        .map((key) => ({ key: key.trim(), value: "", savedKey: key.trim() })));
    }
    next.authMode = entryObj["authMode"] === "bearer" || entryObj["authMode"] === "oauth"
      ? entryObj["authMode"] : "none";
    next.bearerToken = typeof entryObj["bearerToken"] === "string" ? entryObj["bearerToken"] : "";
    next.clearBearerToken = entryObj["clearBearerToken"] === true;
    next.oauthClientId = "";
    next.oauthClientSecret = "";
    next.clearOAuthSecret = false;
    next.oauthScopesText = "";
    next.oauthCallbackPort = "";
    if (entryObj["oauth"] && typeof entryObj["oauth"] === "object") {
      const oauth = entryObj["oauth"] as Record<string, unknown>;
      if (entryObj["authMode"] === undefined) next.authMode = "oauth";
      next.oauthClientId = typeof oauth["clientId"] === "string" ? oauth["clientId"] : "";
      next.oauthClientSecret = typeof oauth["clientSecret"] === "string" ? oauth["clientSecret"] : "";
      next.clearOAuthSecret = oauth["clearClientSecret"] === true;
      next.oauthScopesText = Array.isArray(oauth["scopes"])
        ? oauth["scopes"].map(String).join(" ")
        : "";
      next.oauthCallbackPort =
        typeof oauth["callbackPort"] === "number" ? String(oauth["callbackPort"]) : "";
    } else if (entryObj["auth"] === "oauth" || entryObj["authMode"] === "oauth") {
      next.authMode = "oauth";
    }
  } else {
    next.transport = "stdio";
    next.command = typeof entryObj["command"] === "string" ? entryObj["command"] : "";
    next.argsText = Array.isArray(entryObj["args"])
      ? formatArgsInput(entryObj["args"].map(String))
      : "";
    next.cwd = typeof entryObj["cwd"] === "string" ? entryObj["cwd"] : "";
    next.envRows = [];
    if (entryObj["env"] && typeof entryObj["env"] === "object" && !Array.isArray(entryObj["env"])) {
      next.envRows = Object.entries(entryObj["env"] as Record<string, unknown>).map(
        ([k, v]) => ({ key: k, value: String(v ?? "") }),
      );
    }
    if (Array.isArray(entryObj["preserveEnvKeys"])) {
      next.envRows.push(...entryObj["preserveEnvKeys"]
        .filter((key): key is string => typeof key === "string")
        .filter((key) => !next.envRows.some((row) => row.key.trim() === key.trim()))
        .map((key) => ({ key: key.trim(), value: "", savedKey: key.trim() })));
    }
  }

  return { ok: true, draft: next };
}
