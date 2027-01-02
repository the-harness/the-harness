import { defineTable } from "@harness/sqlite";

export const sessionInteractionsTable = defineTable(`
CREATE TABLE session_interactions (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  data_json TEXT NOT NULL,
  status TEXT NOT NULL,
  result_json TEXT,
  created_at INTEGER NOT NULL
);
`);
