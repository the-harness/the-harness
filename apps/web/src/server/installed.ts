import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const versionsRoot = resolve(homedir(), ".harness", "versions");

function getInstalledVersion(): string | undefined {
  const rel = relative(versionsRoot, fileURLToPath(import.meta.url));
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return undefined;
  return rel.split(sep)[0] || undefined;
}

export function resolveWebHarnessHome(): string {
  return getInstalledVersion() ? join(homedir(), ".harness") : resolve(".harness");
}

export function resolveWebDataDir(configuredDir = process.env.HARNESS_DATA_DIR): string {
  if (configuredDir === "") {
    throw new Error("HARNESS_DATA_DIR must specify a data directory path when set.");
  }
  if (configuredDir && configuredDir !== ":memory:") {
    return resolve(configuredDir);
  }
  return join(resolveWebHarnessHome(), "data");
}

export function resolveWebDatabasePath(configuredDir = process.env.HARNESS_DATA_DIR): string {
  if (configuredDir === ":memory:") return ":memory:";
  return join(resolveWebDataDir(configuredDir), "harness.db");
}

export function applyDefaultInstalledDataDir(): void {
  if (process.env.HARNESS_DATA_DIR === undefined && getInstalledVersion()) {
    process.env.HARNESS_DATA_DIR = join(homedir(), ".harness", "data");
  }
}

export function registerVersionPid(): void {
  const version = getInstalledVersion();
  if (!version) return;
  const pidDir = join(versionsRoot, version, ".pids");
  const pidFile = join(pidDir, String(process.pid));
  try {
    mkdirSync(pidDir, { recursive: true });
    writeFileSync(pidFile, String(process.pid));
    process.once("exit", () => {
      try {
        rmSync(pidFile, { force: true });
      } catch {
        // Best-effort PID file cleanup on process exit.
      }
    });
  } catch {
    // Ignore PID registration errors in read-only or non-versioned environments.
  }
}
