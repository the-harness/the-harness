import type { McpAuthMode, McpServerSnapshot } from "../contract.ts";

export interface McpKeyValueRow {
  key: string;
  value: string;
  reveal?: boolean;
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

export function splitCommandLine(raw: string): { command: string; args: string[] } | undefined {
  const trimmed = raw.trim();
  if (!trimmed || !/\s/.test(trimmed)) return undefined;
  const tokens: string[] = [];
  const re = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)'|(\S+)/g;
  for (const match of trimmed.matchAll(re)) {
    const token = match[1] ?? match[2] ?? match[3] ?? "";
    tokens.push(token.replace(/\\(["'\\])/g, "$1"));
  }
  if (tokens.length < 2) return undefined;
  return { command: tokens[0]!, args: tokens.slice(1) };
}

export function formatArgsInput(args: readonly string[] | undefined): string {
  if (!args || args.length === 0) return "";
  if (args.some((arg) => arg.length === 0 || /\s/.test(arg) || arg.startsWith("["))) {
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
      // Fall through to whitespace splitting.
    }
  }
  const tokens: string[] = [];
  const re = /"([^"\\]*(?:\\.[^"\\]*)*)"|'([^'\\]*(?:\\.[^'\\]*)*)'|(\S+)/g;
  for (const match of trimmed.matchAll(re)) {
    tokens.push((match[1] ?? match[2] ?? match[3] ?? "").replace(/\\(["'\\])/g, "$1"));
  }
  return tokens;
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
    envRows: server?.envKeys?.map((key) => ({ key, value: "" })) ?? [],
    url: server?.url ?? "",
    authMode: server?.authMode ?? "none",
    bearerToken: "",
    clearBearerToken: false,
    headerRows: server?.headerKeys?.map((key) => ({ key, value: "" })) ?? [],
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

  if (draft.transport === "stdio") {
    entry["command"] = draft.command.trim();
    const args = parseArgsInput(draft.argsText);
    if (args.length > 0) entry["args"] = args;
    if (draft.cwd.trim()) entry["cwd"] = draft.cwd.trim();
    const envEntries = draft.envRows
      .filter((r) => r.key.trim())
      .map((r) => [r.key.trim(), r.value] as const);
    if (envEntries.length > 0) entry["env"] = Object.fromEntries(envEntries);
  } else {
    entry["type"] = draft.transport;
    entry["url"] = draft.url.trim();
    const headerEntries = draft.headerRows
      .filter((r) => r.key.trim())
      .map((r) => [r.key.trim(), r.value] as const);
    if (headerEntries.length > 0) entry["headers"] = Object.fromEntries(headerEntries);
    if (draft.authMode === "oauth") {
      const oauth: Record<string, unknown> = {};
      if (draft.oauthClientId.trim()) oauth["clientId"] = draft.oauthClientId.trim();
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

  const next: McpFormDraft = {
    ...base,
    name: entryName ?? base.name,
    enabled:
      typeof entryObj["enabled"] === "boolean"
        ? entryObj["enabled"]
        : typeof entryObj["disabled"] === "boolean"
          ? !entryObj["disabled"]
          : base.enabled,
  };

  const rawType = entryObj["transport"] ?? entryObj["type"];
  const isRemote =
    rawType === "http" ||
    rawType === "sse" ||
    rawType === "streamable-http" ||
    (typeof entryObj["url"] === "string" && !entryObj["command"]);

  if (isRemote) {
    next.transport = rawType === "sse" ? "sse" : "http";
    next.url = typeof entryObj["url"] === "string" ? entryObj["url"] : "";
    if (entryObj["headers"] && typeof entryObj["headers"] === "object" && !Array.isArray(entryObj["headers"])) {
      next.headerRows = Object.entries(entryObj["headers"] as Record<string, unknown>).map(
        ([k, v]) => ({ key: k, value: String(v ?? "") }),
      );
    }
    if (entryObj["oauth"] && typeof entryObj["oauth"] === "object") {
      const oauth = entryObj["oauth"] as Record<string, unknown>;
      next.authMode = "oauth";
      next.oauthClientId = typeof oauth["clientId"] === "string" ? oauth["clientId"] : "";
      next.oauthScopesText = Array.isArray(oauth["scopes"])
        ? oauth["scopes"].map(String).join(" ")
        : "";
      next.oauthCallbackPort =
        typeof oauth["callbackPort"] === "number" ? String(oauth["callbackPort"]) : "";
    } else if (entryObj["auth"] === "oauth") {
      next.authMode = "oauth";
    }
  } else {
    next.transport = "stdio";
    next.command = typeof entryObj["command"] === "string" ? entryObj["command"] : "";
    next.argsText = Array.isArray(entryObj["args"])
      ? formatArgsInput(entryObj["args"].map(String))
      : "";
    next.cwd = typeof entryObj["cwd"] === "string" ? entryObj["cwd"] : "";
    if (entryObj["env"] && typeof entryObj["env"] === "object" && !Array.isArray(entryObj["env"])) {
      next.envRows = Object.entries(entryObj["env"] as Record<string, unknown>).map(
        ([k, v]) => ({ key: k, value: String(v ?? "") }),
      );
    }
  }

  return { ok: true, draft: next };
}
