import { defineTable } from "@harness/sqlite";

export const remoteLlmExecutionTable = defineTable(`
CREATE TABLE remote_llm_execution (
  harness_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  execution TEXT NOT NULL,
  PRIMARY KEY (harness_id, provider_id)
);
`);
