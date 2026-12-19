import { defineTable } from "@harness/sqlite";

export const executorsTable = defineTable(`
CREATE TABLE executors (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  host TEXT NOT NULL,
  port INTEGER,
  user TEXT,
  identity_file TEXT
);
`);
