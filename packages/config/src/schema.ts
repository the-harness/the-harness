import { defineTable } from "@harness/sqlite";

export const configEntriesTable = defineTable(`
CREATE TABLE config_entries (
  bucket TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (bucket, key)
);
`);
