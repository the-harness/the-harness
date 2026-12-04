import { inject } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { SkillSource } from "@harness/skills";
import { SqliteService } from "@harness/sqlite";
import { StateSyncServerService } from "@harness/state-sync";
import { variant } from "@harness/variants";
import { computed, shallowReactive } from "reactivity";
import { fetchKimiMarketplace, useMarketplaceController } from "./marketplace.ts";
import {
  KimiPluginsRpc,
  KimiPluginsStateSync,
  type KimiPluginManifest,
  type KimiPluginSummary,
} from "./types.ts";

@variant("harness:kimi-plugins:skill-source")
export class KimiPluginSkillSource extends SkillSource {
  declare readonly pluginId: string;
  declare readonly skillInstructions?: string;

  override formatName(name: string): string {
    return `${this.pluginId}:${name}`;
  }

  override instructions(): string | undefined {
    return this.skillInstructions;
  }
}

export class KimiPluginRegistry {
  private readonly db = inject(SqliteService);
  private readonly manifests = shallowReactive(new Map<string, KimiPluginManifest>());
  private readonly mcpOverrides = shallowReactive(new Map<string, boolean>());

  readonly plugins = computed<readonly KimiPluginManifest[]>(() => [...this.manifests.values()]);

  constructor() {
    this.db.createTable(
      "kimi_plugin_mcp_overrides",
      "plugin_id TEXT NOT NULL, server_name TEXT NOT NULL, enabled INTEGER NOT NULL, PRIMARY KEY (plugin_id, server_name)",
    );
    for (const row of this.db.read<{ plugin_id: string; server_name: string; enabled: number }>(
      "SELECT plugin_id, server_name, enabled FROM kimi_plugin_mcp_overrides",
    )) {
      this.mcpOverrides.set(`${row.plugin_id}\0${row.server_name}`, row.enabled !== 0);
    }
  }

  register(manifest: KimiPluginManifest): () => void {
    this.manifests.set(manifest.id, manifest);
    return () => {
      if (this.manifests.get(manifest.id) === manifest) {
        this.manifests.delete(manifest.id);
      }
    };
  }

  isMcpEnabled(pluginId: string, serverName: string): boolean {
    return this.mcpOverrides.get(`${pluginId}\0${serverName}`) ?? true;
  }

  setMcpEnabled(pluginId: string, serverName: string, enabled: boolean): void {
    this.mcpOverrides.set(`${pluginId}\0${serverName}`, enabled);
    this.db.write(() => [
      [
        "INSERT INTO kimi_plugin_mcp_overrides (plugin_id, server_name, enabled) VALUES (?, ?, ?) ON CONFLICT (plugin_id, server_name) DO UPDATE SET enabled = excluded.enabled",
        pluginId,
        serverName,
        enabled ? 1 : 0,
      ],
    ]);
  }
}

export function useKimiPluginsHandlers(): void {
  const registry = inject(KimiPluginRegistry);
  const marketplace = useMarketplaceController(inject(SqliteService));

  const summaries = computed<Readonly<Record<string, KimiPluginSummary>>>(() => {
    const out: Record<string, KimiPluginSummary> = {};
    for (const manifest of registry.plugins.value) {
      out[manifest.id] = {
        id: manifest.id,
        commandNames: manifest.commands.map((cmd) => cmd.name),
        agentNames: manifest.agents.map((agent) => agent.name),
        hooksCount: manifest.hooks.length,
        mcpServers: Object.entries(manifest.mcpServers).map(([name, server]) => ({
          name,
          transport: server.transport,
          enabled: registry.isMcpEnabled(manifest.id, name),
        })),
        hasSystemPrompt: Boolean(manifest.systemPrompt),
        sessionStartSkill: manifest.sessionStartSkill,
      };
    }
    return out;
  });

  inject(RpcServerService).useHandlers(KimiPluginsRpc, {
    listMarketplace: () => fetchKimiMarketplace(marketplace.config.value.marketplaceUrl),
    async setMarketplaceConfig(patch) {
      marketplace.setConfig(patch);
    },
    checkMarketplaceUpdates: () => marketplace.checkUpdates(),
    async setMcpEnabled({ pluginId, serverName, enabled }) {
      registry.setMcpEnabled(pluginId, serverName, enabled);
    },
  });
  inject(StateSyncServerService).useHandlers(KimiPluginsStateSync, {
    summaries: () => summaries,
    marketplaceConfig: () => marketplace.config,
  });
}
