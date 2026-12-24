import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveToolPath } from "@harness/executor-manager";
import { OsFsPath } from "@harness/fs";

export type PiPathResolver = string | { resolve(path: string): string };

export function resolvePiPath(path: string, cwd: PiPathResolver): string {
  const normalized = path.startsWith("@") ? path.slice(1) : path;
  const target = normalized.startsWith("file://") ? fileURLToPath(normalized) : normalized;
  if (typeof cwd !== "string") {
    return resolve(cwd.resolve(target));
  }
  if (target === "~") {
    return resolve(homedir());
  }
  if (target.startsWith("~/") || target.startsWith("~\\")) {
    return resolve(homedir(), target.slice(2));
  }
  return isAbsolute(target) ? resolve(target) : resolve(cwd, target);
}

export function resolvePiOsPath(rawPath: string, cwd: OsFsPath): OsFsPath {
  const normalized = rawPath.startsWith("@") ? rawPath.slice(1) : rawPath;
  const target =
    cwd.executorId === undefined && normalized.startsWith("file://")
      ? fileURLToPath(normalized)
      : normalized;
  if (
    cwd.executorId === undefined &&
    (target === "~" || target.startsWith("~/") || target.startsWith("~\\"))
  ) {
    const home = homedir();
    const localPath = target === "~" ? home : resolve(home, target.slice(2));
    return OsFsPath.create({ harnessId: cwd.harnessId, path: localPath });
  }
  const resolved = resolveToolPath(target, cwd);
  if (!resolved) {
    throw new Error(`Invalid path: ${rawPath}`);
  }
  return resolved;
}
