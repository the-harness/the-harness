import { defineTable } from "@harness/sqlite";

export const sessionsTable = defineTable(`
CREATE TABLE sessions (
  id TEXT PRIMARY KEY
);
`);
