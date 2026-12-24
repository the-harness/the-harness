import { defineTable } from "@harness/sqlite";

export const sharesTable = defineTable(`
CREATE TABLE shares (
  id TEXT PRIMARY KEY,
  secret_sha256 TEXT NOT NULL,
  label TEXT,
  grants_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
`);
