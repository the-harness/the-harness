import { defineTable } from "@harness/sqlite";

export const tokenUsageRecordsTable = defineTable(`
CREATE TABLE token_usage_records (
  id TEXT PRIMARY KEY,
  session_id TEXT,
  parent_session_id TEXT,
  root_session_id TEXT,
  workspace_id TEXT,
  message_id TEXT,
  source_type TEXT NOT NULL,
  source_path TEXT NOT NULL,
  source_json TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  served_model_id TEXT,
  status TEXT NOT NULL,
  input_tokens INTEGER,
  output_tokens INTEGER,
  cache_read_tokens INTEGER,
  cache_write_tokens INTEGER,
  reasoning_tokens INTEGER,
  usage_json TEXT NOT NULL,
  cost_amount REAL,
  cost_currency TEXT,
  cost_json TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_token_usage_session ON token_usage_records (session_id, created_at);
CREATE INDEX idx_token_usage_root_session ON token_usage_records (root_session_id, created_at);
CREATE INDEX idx_token_usage_created_at ON token_usage_records (created_at);
CREATE INDEX idx_token_usage_provider_model ON token_usage_records (provider_id, model_id, created_at);
CREATE INDEX idx_token_usage_source_type ON token_usage_records (source_type, created_at);
CREATE INDEX idx_token_usage_source_path ON token_usage_records (source_path, created_at);
`);
