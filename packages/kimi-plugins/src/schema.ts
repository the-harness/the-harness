import { defineTable } from "@harness/sqlite";

export const kimiPluginMcpOverridesTable = defineTable(`
CREATE TABLE kimi_plugin_mcp_overrides (
  plugin_id TEXT NOT NULL,
  server_name TEXT NOT NULL,
  enabled INTEGER NOT NULL,
  PRIMARY KEY (plugin_id, server_name)
);
`);

export const kimiPluginSettingsTable = defineTable(`
CREATE TABLE kimi_plugin_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`);
