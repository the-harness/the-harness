import { existsSync, readFileSync, watch, type FSWatcher } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { inject, optionalInject } from "@harness/di";
import { onScopeDispose } from "reactivity";
import { z } from "zod";
import { McpService, type McpServerConfig } from "./service.ts";
import type { McpServerSource } from "./contract.ts";

const RawMcpEntrySchema = z
  .object({
    type: z.enum(["stdio", "http", "sse", "streamable-http"]).optional(),
    transport: z.enum(["stdio", "http", "sse", "streamable-http"]).optional(),
    command: z.string().optional(),
    args: z.array(z.string()).readonly().optional(),
    env: z.record(z.string(), z.string()).optional(),
    cwd: z.string().optional(),
    url: z.string().optional(),
    headers: z.record(z.string(), z.string()).optional(),
    disabled: z.boolean().optional(),
    enabled: z.boolean().optional(),
    startupTimeoutMs: z.number().int().positive().optional(),
    toolTimeoutMs: z.number().int().positive().optional(),
    enabledTools: z.array(z.string()).readonly().optional(),
    disabledTools: z.array(z.string()).readonly().optional(),
    auth: z
      .union([
        z.literal("oauth"),
        z.object({
          mode: z.enum(["none", "bearer", "oauth"]).optional(),
          bearerTokenEnvVar: z.string().optional(),
          clientId: z.string().optional(),
          clientSecret: z.string().optional(),
          scopes: z.array(z.string()).readonly().optional(),
          callbackPort: z.number().int().min(1024).max(65535).optional(),
        }),
      ])
      .optional(),
    oauth: z
      .union([
        z.literal(false),
        z.object({
          clientId: z.string().optional(),
          clientSecret: z.string().optional(),
          scopes: z.array(z.string()).readonly().optional(),
          callbackPort: z.number().int().min(1024).max(65535).optional(),
        }),
      ])
      .optional(),
    bearerTokenEnvVar: z.string().optional(),
  })
  .passthrough();

const RawMcpFileSchema = z.object({
  mcpServers: z.record(z.string(), RawMcpEntrySchema).optional(),
  servers: z.record(z.string(), RawMcpEntrySchema).optional(),
});

function expandEnvValue(raw: string): string {
  return raw.replace(/\$\{(?:env:)?([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name: string) => {
    return process.env[name] ?? "";
  });
}

function expandRecord(record: Record<string, string> | undefined): Record<string, string> | undefined {
  if (!record) return undefined;
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(record)) {
    result[key] = expandEnvValue(value);
  }
  return result;
}

export interface DiscoveredMcpFile {
  readonly path: string;
  readonly source: Extract<McpServerSource, "user" | "project">;
}

export function defaultMcpConfigFiles(cwd = process.cwd()): readonly DiscoveredMcpFile[] {
  const home = homedir();
  const candidates: DiscoveredMcpFile[] = [
    { path: join(home, ".harness", "mcp.json"), source: "user" },
    { path: join(home, ".agents", "mcp.json"), source: "user" },
    { path: join(cwd, ".mcp.json"), source: "project" },
    { path: join(cwd, ".harness", "mcp.json"), source: "project" },
  ];
  const seen = new Set<string>();
  return candidates.filter((item) => {
    const resolved = resolve(item.path);
    if (seen.has(resolved)) return false;
    seen.add(resolved);
    return true;
  });
}

export function loadMcpConfigFile(
  filePath: string,
  source: Extract<McpServerSource, "user" | "project">,
): readonly McpServerConfig[] {
  if (!existsSync(filePath)) return [];
  let rawJson: unknown;
  try {
    rawJson = JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return [];
  }
  const parsed = RawMcpFileSchema.safeParse(rawJson);
  if (!parsed.success) return [];

  const entries = {
    ...(parsed.data.servers ?? {}),
    ...(parsed.data.mcpServers ?? {}),
  };
  const baseDir = dirname(resolve(filePath));
  const configs: McpServerConfig[] = [];

  for (const [name, entry] of Object.entries(entries)) {
    const enabled = entry.enabled ?? (entry.disabled === undefined ? true : !entry.disabled);
    const transportKind =
      entry.transport ?? entry.type ?? (entry.command ? "stdio" : entry.url ? "http" : undefined);

    if (transportKind === "stdio" && entry.command) {
      const cwd = entry.cwd
        ? isAbsolute(entry.cwd)
          ? entry.cwd
          : resolve(baseDir, entry.cwd)
        : undefined;
      configs.push({
        id: `${source}:${name}`,
        label: name,
        source,
        readonly: true,
        enabled,
        transport: "stdio",
        command: entry.command,
        args: entry.args,
        env: expandRecord(entry.env),
        cwd,
        startupTimeoutMs: entry.startupTimeoutMs,
        toolTimeoutMs: entry.toolTimeoutMs,
        enabledTools: entry.enabledTools,
        disabledTools: entry.disabledTools,
      });
      continue;
    }

    if ((transportKind === "http" || transportKind === "sse" || transportKind === "streamable-http") && entry.url) {
      const transport = transportKind === "sse" ? "sse" : "http";
      const bearerEnvVar =
        entry.bearerTokenEnvVar ??
        (typeof entry.auth === "object" ? entry.auth.bearerTokenEnvVar : undefined);
      const bearerToken = bearerEnvVar ? process.env[bearerEnvVar] : undefined;
      const oauthObj =
        entry.oauth && typeof entry.oauth === "object"
          ? entry.oauth
          : typeof entry.auth === "object" && entry.auth.mode === "oauth"
            ? entry.auth
            : undefined;
      const useOAuth =
        entry.oauth !== false &&
        (entry.auth === "oauth" ||
          (typeof entry.auth === "object" && entry.auth.mode === "oauth") ||
          oauthObj !== undefined);

      configs.push({
        id: `${source}:${name}`,
        label: name,
        source,
        readonly: true,
        enabled,
        transport,
        url: entry.url,
        headers: expandRecord(entry.headers),
        authMode: bearerToken ? "bearer" : useOAuth ? "oauth" : "none",
        bearerToken,
        oauth: useOAuth
          ? {
              clientId: oauthObj?.clientId,
              clientSecret: oauthObj?.clientSecret,
              scopes: oauthObj?.scopes,
              callbackPort: oauthObj?.callbackPort,
            }
          : undefined,
        startupTimeoutMs: entry.startupTimeoutMs,
        toolTimeoutMs: entry.toolTimeoutMs,
        enabledTools: entry.enabledTools,
        disabledTools: entry.disabledTools,
      });
    }
  }

  return configs;
}

export interface UseMcpConfigFilesOptions {
  readonly cwd?: string;
  readonly files?: readonly DiscoveredMcpFile[];
  readonly watch?: boolean;
}

export function useMcpConfigFiles(options: UseMcpConfigFilesOptions = {}): void {
  const mcp = optionalInject(McpService) ?? inject(McpService);
  const files = options.files ?? defaultMcpConfigFiles(options.cwd);
  const registrations = new Map<string, () => void>();
  const watchers: FSWatcher[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;

  const sync = () => {
    const merged = new Map<string, McpServerConfig>();
    for (const file of files) {
      for (const config of loadMcpConfigFile(file.path, file.source)) {
        merged.set(config.id, config);
      }
    }
    for (const [id, dispose] of registrations) {
      if (!merged.has(id)) {
        dispose();
        registrations.delete(id);
      }
    }
    for (const [id, config] of merged) {
      registrations.get(id)?.();
      registrations.set(id, mcp.registerServer(config));
    }
  };

  sync();

  if (options.watch !== false) {
    const scheduleSync = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(sync, 200);
    };
    const watchedDirs = new Set<string>();
    for (const file of files) {
      const dir = dirname(resolve(file.path));
      if (watchedDirs.has(dir) || !existsSync(dir)) continue;
      watchedDirs.add(dir);
      try {
        watchers.push(watch(dir, { persistent: false }, scheduleSync));
      } catch {
        // Ignore watch errors on unsupported filesystems.
      }
    }
  }

  onScopeDispose(() => {
    if (timer) clearTimeout(timer);
    for (const watcher of watchers) watcher.close();
    for (const dispose of registrations.values()) dispose();
    registrations.clear();
  });
}
