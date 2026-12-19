import { homedir } from "node:os";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";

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
