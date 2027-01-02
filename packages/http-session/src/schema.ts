import { defineTable } from "@harness/sqlite";

export const httpSessionCredentialsTable = defineTable(`
CREATE TABLE http_session_credentials (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  salt TEXT NOT NULL,
  fingerprint TEXT NOT NULL
);
`);

export const httpSessionsTable = defineTable(`
CREATE TABLE http_sessions (
  digest TEXT PRIMARY KEY,
  origin TEXT NOT NULL,
  scope TEXT NOT NULL,
  surface_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
`);
