import { defineTable } from "@harness/sqlite";

export const accessTokensTable = defineTable(`
CREATE TABLE access_tokens (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  token TEXT NOT NULL
);
`);
