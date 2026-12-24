import { defineTable } from "@harness/sqlite";

export const accessTokensTable = defineTable(`
CREATE TABLE access_tokens (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  token TEXT NOT NULL
);
`);

export const scopedAccessTokensTable = defineTable(`
CREATE TABLE scoped_access_tokens (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  token_prefix TEXT NOT NULL,
  secret_sha256 TEXT NOT NULL,
  grants_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);
`);
