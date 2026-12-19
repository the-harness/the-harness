import { defineTable } from "@harness/sqlite";

export const sessionStorageTable = defineTable(`
CREATE TABLE session_storage (
  session_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (session_id, key)
);
`);
