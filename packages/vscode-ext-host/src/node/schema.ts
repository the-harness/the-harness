import { defineTable } from "@harness/sqlite";

export const extensionEnvironmentsTable = defineTable(`
CREATE TABLE extension_environments (
  storage_file TEXT PRIMARY KEY,
  entries TEXT NOT NULL
);
`);
