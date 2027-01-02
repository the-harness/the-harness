import { defineTable } from "@harness/sqlite";

export const harnessIdentityTable = defineTable(`
CREATE TABLE harness_identity (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  harness_id TEXT NOT NULL
);
`);
