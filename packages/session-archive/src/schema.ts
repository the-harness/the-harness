import { defineTable } from "@harness/sqlite";

export const sessionArchivesTable = defineTable(`
CREATE TABLE session_archives (
  session_id TEXT PRIMARY KEY,
  archived_at INTEGER NOT NULL
);
CREATE INDEX idx_session_archives_at ON session_archives (archived_at DESC, session_id DESC);
`);
