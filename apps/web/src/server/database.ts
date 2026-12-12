import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { SqliteServiceOptions } from "@harness/sqlite";

export const HARNESS_SCHEMA_VERSION = 1;

export function isInstalledRuntime(moduleUrl: string): boolean {
  const currentDir = dirname(fileURLToPath(moduleUrl));
  const versionsRoot = resolve(join(homedir(), ".harness", "versions"));
  return currentDir.startsWith(`${versionsRoot}/`) || process.env.HARNESS_INSTALLED === "1";
}

export function applyDefaultInstalledDataDir(moduleUrl: string): void {
  if (process.env.HARNESS_DATA_DIR !== undefined) return;
  if (isInstalledRuntime(moduleUrl)) {
    process.env.HARNESS_DATA_DIR = join(homedir(), ".harness", "data");
  }
}

export function resolveWebHarnessHome(): string {
  return isInstalledRuntime(import.meta.url) ? join(homedir(), ".harness") : resolve(".harness");
}

export function registerVersionPid(moduleUrl: string): () => void {
  const currentFile = fileURLToPath(moduleUrl);
  const versionsRoot = join(homedir(), ".harness", "versions");
  const normalizedRoot = `${resolve(versionsRoot)}/`;
  if (!currentFile.startsWith(normalizedRoot)) {
    return () => {};
  }
  const versionName = currentFile.slice(normalizedRoot.length).split("/")[0];
  if (!versionName) return () => {};
  const pidDir = join(versionsRoot, versionName, ".pids");
  const pidFile = join(pidDir, String(process.pid));
  try {
    mkdirSync(pidDir, { recursive: true });
    writeFileSync(pidFile, String(process.pid));
  } catch {
    return () => {};
  }
  return () => {
    try {
      rmSync(pidFile, { force: true });
    } catch {}
  };
}

export function resolveWebDataDir(): string {
  const dir = process.env.HARNESS_DATA_DIR;
  if (dir !== undefined) {
    if (dir === "") throw new Error("HARNESS_DATA_DIR must specify a data directory path when set.");
    if (dir === ":memory:") return resolve(".harness/data");
    return resolve(dir);
  }
  return resolve(".harness/data");
}

export function resolveWebDatabasePath(): string {
  if (process.env.HARNESS_DATA_DIR === ":memory:") return ":memory:";
  return join(resolveWebDataDir(), "harness.db");
}

export function resolveWebDatabaseOptions(): SqliteServiceOptions {
  const path = resolveWebDatabasePath();
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  return { path, schemaVersion: HARNESS_SCHEMA_VERSION };
}
