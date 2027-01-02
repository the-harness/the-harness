import { defineTable } from "@harness/sqlite";

export const configuredAcpAgentsTable = defineTable(`
CREATE TABLE configured_acp_agents (
  id TEXT PRIMARY KEY,
  configuration TEXT NOT NULL
);
`);
