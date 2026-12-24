import { defineTable } from "@harness/sqlite";

export const browserCredentialsTable = defineTable(`
CREATE TABLE browser_credentials (
  id TEXT PRIMARY KEY,
  origin TEXT NOT NULL,
  hostname TEXT NOT NULL,
  username TEXT NOT NULL,
  password_enc TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_browser_credentials_hostname ON browser_credentials (hostname);
`);
