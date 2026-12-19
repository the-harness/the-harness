import { defineTable } from "@harness/sqlite";

export const sessionCatalogTable = defineTable(`
CREATE TABLE session_catalog (
  id TEXT PRIMARY KEY,
  parent_id TEXT,
  archived INTEGER NOT NULL DEFAULT 0,
  archived_at INTEGER,
  draft INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_session_catalog_parent ON session_catalog (parent_id);
CREATE INDEX idx_session_catalog_archived_at ON session_catalog (archived, archived_at);
`);
