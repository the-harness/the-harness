import { defineTable } from "@harness/sqlite";

export const sessionDigestsTable = defineTable(`
CREATE TABLE session_digests (
  id TEXT PRIMARY KEY,
  digest TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX idx_session_digests_parent
  ON session_digests (json_extract(digest, '$."core:session:parentId"'))
  WHERE json_extract(digest, '$."core:session:parentId"') IS NOT NULL;
`);
