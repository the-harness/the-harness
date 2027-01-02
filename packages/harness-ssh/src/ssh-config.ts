import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import type { SshConfigHost } from "./contract.ts";

function expandHome(value: string): string {
  if (value === "~") return homedir();
  if (value.startsWith("~/") || value.startsWith("~\\")) {
    return join(homedir(), value.slice(2));
  }
  return value;
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

async function resolveIncludeFiles(pattern: string, baseDir: string): Promise<string[]> {
  const expanded = expandHome(unquote(pattern));
  const full = isAbsolute(expanded) ? expanded : join(baseDir, expanded);
  const star = full.indexOf("*");
  if (star === -1) return [full];
  const beforeStar = full.slice(0, star);
  const dir = dirname(`${beforeStar}x`);
  const prefix = beforeStar.slice(dir.endsWith("/") ? dir.length : dir.length + 1);
  const suffix = full.slice(full.lastIndexOf("*") + 1);
  try {
    const entries = await readdir(dir);
    return entries
      .filter((name) => name.startsWith(prefix) && name.endsWith(suffix))
      .map((name) => join(dir, name));
  } catch {
    return [];
  }
}

function isConcreteHostAlias(alias: string): boolean {
  if (!alias || alias === "*") return false;
  if (alias.startsWith("!") || /[*?]/.test(alias)) return false;
  if (/(^|\/)\./.test(alias)) return false;
  return true;
}

async function parseConfigFile(
  filePath: string,
  visited: Set<string>,
  out: Map<string, SshConfigHost>,
): Promise<void> {
  if (visited.has(filePath)) return;
  visited.add(filePath);

  let content: string;
  try {
    content = await readFile(filePath, "utf8");
  } catch {
    return;
  }

  let currentAliases: string[] = [];
  let currentProps: {
    hostName?: string;
    user?: string;
    port?: number;
    identityFile?: string;
  } = {};

  const flush = () => {
    for (const alias of currentAliases) {
      if (!isConcreteHostAlias(alias) || out.has(alias)) continue;
      out.set(alias, {
        alias,
        hostName: currentProps.hostName,
        user: currentProps.user,
        port: currentProps.port,
        identityFile: currentProps.identityFile,
      });
    }
  };

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const match = /^([A-Za-z][A-Za-z0-9]*)\s*(?:=|\s+)\s*(.+)$/.exec(line);
    if (!match) continue;
    const key = match[1]!.toLowerCase();
    const val = match[2]!.trim();

    if (key === "include") {
      flush();
      currentAliases = [];
      currentProps = {};
      for (const part of val.split(/\s+/)) {
        const files = await resolveIncludeFiles(part, dirname(filePath));
        for (const inc of files) {
          await parseConfigFile(inc, visited, out);
        }
      }
      continue;
    }

    if (key === "host") {
      flush();
      currentAliases = val.split(/\s+/).map(unquote).filter(Boolean);
      currentProps = {};
      continue;
    }

    if (key === "match") {
      flush();
      currentAliases = [];
      currentProps = {};
      continue;
    }

    if (currentAliases.length === 0) continue;
    if (key === "hostname") currentProps.hostName ??= unquote(val);
    else if (key === "user") currentProps.user ??= unquote(val);
    else if (key === "port") {
      const parsed = Number(unquote(val));
      if (Number.isInteger(parsed) && parsed > 0) currentProps.port ??= parsed;
    } else if (key === "identityfile") {
      currentProps.identityFile ??= unquote(val);
    }
  }
  flush();
}

export async function listSshConfigHosts(
  configPath = join(homedir(), ".ssh", "config"),
): Promise<readonly SshConfigHost[]> {
  const out = new Map<string, SshConfigHost>();
  await parseConfigFile(configPath, new Set(), out);
  return [...out.values()];
}

function formatConfigValue(value: string): string {
  return /\s/.test(value) ? `"${value}"` : value;
}

export async function addSshConfigHost(
  entry: SshConfigHost,
  configPath = join(homedir(), ".ssh", "config"),
): Promise<void> {
  const alias = entry.alias.trim();
  if (!isConcreteHostAlias(alias) || /\s/.test(alias)) {
    throw new Error(`Invalid SSH host alias: ${entry.alias}`);
  }

  const existing = await listSshConfigHosts(configPath);
  if (existing.some((item) => item.alias === alias)) {
    throw new Error(`SSH host '${alias}' already exists in ${configPath}`);
  }

  const lines = [`Host ${alias}`];
  if (entry.hostName?.trim()) {
    lines.push(`  HostName ${formatConfigValue(entry.hostName.trim())}`);
  }
  if (entry.user?.trim()) {
    lines.push(`  User ${formatConfigValue(entry.user.trim())}`);
  }
  if (entry.port !== undefined) {
    lines.push(`  Port ${entry.port}`);
  }
  if (entry.identityFile?.trim()) {
    lines.push(`  IdentityFile ${formatConfigValue(entry.identityFile.trim())}`);
  }
  const block = `${lines.join("\n")}\n`;

  await mkdir(dirname(configPath), { recursive: true, mode: 0o700 });

  let current = "";
  try {
    current = await readFile(configPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  const separator =
    current.length === 0 ? "" : current.endsWith("\n\n") ? "" : current.endsWith("\n") ? "\n" : "\n\n";
  await writeFile(configPath, `${current}${separator}${block}`, { encoding: "utf8", mode: 0o600 });
}
