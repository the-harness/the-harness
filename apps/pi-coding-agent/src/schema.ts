import { defineTable } from "@harness/sqlite";

export const piCliSessionsTable = defineTable(
  `
CREATE TABLE pi_cli_sessions (
  id TEXT PRIMARY KEY,
  cwd TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  parent_id TEXT,
  name TEXT,
  created_at INTEGER,
  deleted_at INTEGER,
  model_provider TEXT,
  model_id TEXT,
  thinking TEXT
);
`,
  [() => import("./migrations/0001-add-session-metadata-columns.ts")],
);

export const piCliTreesTable = defineTable(`
CREATE TABLE pi_cli_trees (
  session_id TEXT PRIMARY KEY,
  state TEXT NOT NULL
);
`);
