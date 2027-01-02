import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

export interface SshConfigHost {
  readonly alias: string;
  readonly hostName?: string;
  readonly user?: string;
  readonly port?: number;
  readonly identityFile?: string;
}

function unquote(value: string): string {
  return value.length >= 2 &&
    ((value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'")))
    ? value.slice(1, -1)
    : value;
}

export async function listSshConfigHosts(
  configPath = join(homedir(), ".ssh", "config"),
): Promise<SshConfigHost[]> {
  let raw: string;
  try {
    raw = await readFile(configPath, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return [];
    throw err;
  }

  const hosts: SshConfigHost[] = [];
  let current: {
    aliases: string[];
    hostName?: string;
    user?: string;
    port?: number;
    identityFile?: string;
  } | null = null;

  const flush = () => {
    if (!current) return;
    for (const alias of current.aliases) {
      if (!alias || alias.includes("*") || alias.includes("?") || alias.startsWith("!")) continue;
      hosts.push({
        alias,
        hostName: current.hostName,
        user: current.user,
        port: current.port,
        identityFile: current.identityFile,
      });
    }
    current = null;
  };

  for (const rawLine of raw.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match = /^([A-Za-z][A-Za-z0-9]*)(?:\s*=\s*|\s+)(.+)$/.exec(trimmed);
    if (!match) continue;
    const key = match[1]!.toLowerCase();
    const value = unquote(match[2]!.trim());
    if (key === "host") {
      flush();
      current = { aliases: value.split(/\s+/).filter(Boolean) };
      continue;
    }
    if (!current) continue;
    if (key === "hostname") current.hostName = value;
    else if (key === "user") current.user = value;
    else if (key === "port") {
      const parsed = Number(value);
      if (Number.isInteger(parsed) && parsed > 0 && parsed <= 65535) current.port = parsed;
    } else if (key === "identityfile") {
      current.identityFile ??= value;
    }
  }
  flush();
  return hosts;
}
