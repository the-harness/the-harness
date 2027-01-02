import { defineTable } from "@harness/sqlite";

export const providerManagerTable = defineTable(`
CREATE TABLE provider_manager (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL
);
`);
