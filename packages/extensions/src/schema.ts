import { defineTable } from "@harness/sqlite";

export const extensionsTable = defineTable(`
CREATE TABLE extensions (
  id TEXT PRIMARY KEY,
  installation TEXT NOT NULL
);
`);
