import { defineTable } from "@harness/sqlite";

export const sessionDigestsTable = defineTable(`
CREATE TABLE session_digests (
  id TEXT PRIMARY KEY,
  digest TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
`);
