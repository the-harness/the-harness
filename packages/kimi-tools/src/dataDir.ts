import { join, resolve } from "node:path";

export function resolveKimiDataDir(category: string, sessionId?: string): string {
  const configured = process.env["HARNESS_DATA_DIR"];
  const root = resolve(configured && configured !== ":memory:" ? configured : ".harness/data");
  const sanitized = sessionId?.replaceAll(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 64);
  return sanitized ? join(root, "sessions", sanitized, category) : join(root, category);
}
