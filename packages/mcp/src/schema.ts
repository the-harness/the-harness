import { defineTable } from "@harness/sqlite";

export const configuredMcpServersTable = defineTable(`
CREATE TABLE configured_mcp_servers (
  id TEXT PRIMARY KEY,
  configuration TEXT NOT NULL
);
`);
