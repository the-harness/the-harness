import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { SqliteServiceOptions } from "@harness/sqlite";

export function resolveWebDatabaseOptions(): SqliteServiceOptions {
  const path = process.env.HARNESS_CHAT_DB ?? ".harness/chat.db";
  if (path === "") throw new Error("HARNESS_CHAT_DB must specify a database path when set.");
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  return { path };
}
