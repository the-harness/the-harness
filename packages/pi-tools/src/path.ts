import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export type PiPathResolver = string | { resolve(path: string): string };

export function resolvePiPath(path: string, cwd: PiPathResolver): string {
  const normalized = path.startsWith("@") ? path.slice(1) : path;
  const target = normalized.startsWith("file://") ? fileURLToPath(normalized) : path;
  return typeof cwd === "string" ? resolve(cwd, target) : cwd.resolve(target);
}
