import { defineTable } from "@harness/sqlite";

export const sessionSearchDocsTable = defineTable(`
CREATE TABLE session_search_docs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  node_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  batch_index INTEGER NOT NULL,
  msg_index INTEGER NOT NULL,
  message_id TEXT NOT NULL,
  type TEXT NOT NULL,
  timestamp INTEGER NOT NULL,
  surface TEXT NOT NULL DEFAULT 'current',
  text_preview TEXT NOT NULL,
  tool_name TEXT,
  file_path TEXT,
  is_error INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_session_search_docs_session_seq ON session_search_docs (session_id, seq);
CREATE INDEX idx_session_search_docs_session_ts ON session_search_docs (session_id, timestamp);
CREATE INDEX idx_session_search_docs_node ON session_search_docs (node_id);
CREATE INDEX idx_session_search_docs_type_surface_ts ON session_search_docs (type, surface, timestamp DESC);
CREATE INDEX idx_session_search_docs_file_path ON session_search_docs (file_path, timestamp DESC) WHERE file_path IS NOT NULL;
CREATE INDEX idx_session_search_docs_tool_name ON session_search_docs (tool_name, timestamp DESC) WHERE tool_name IS NOT NULL;
CREATE INDEX idx_session_search_docs_errors ON session_search_docs (timestamp DESC) WHERE is_error = 1;
`);

export const sessionSearchStateTable = defineTable(`
CREATE TABLE session_search_state (
  session_id TEXT PRIMARY KEY,
  indexed_head_id TEXT,
  updated_at INTEGER NOT NULL
);
`);

export const sessionSearchConfigTable = defineTable(`
CREATE TABLE session_search_config (
  type TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL,
  max_chars INTEGER NOT NULL
);
`);
