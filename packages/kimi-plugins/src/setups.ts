import { defineSetup, inject, useSetup } from "@harness/di";
import { ExtensionService } from "@harness/extensions";
import { HarnessIdentityService } from "@harness/harness-identity";
import { RpcServerService } from "@harness/rpc";
import { SessionRuntimeManager } from "@harness/session-runtime";
import { SqliteService } from "@harness/sqlite";
import { StateSyncServerService, SyncedValueHost } from "@harness/state-sync";
import { computed } from "reactivity";
import { fetchKimiMarketplace, getMarketplaceController } from "./marketplace.ts";
import { registerKimiPluginSource, type KimiPluginSourceOptions } from "./provider.ts";
import { KimiPluginRegistry } from "./registry.ts";
import { setupPluginAgent, setupPluginSession } from "./session.ts";
import { KimiPluginsRpc, KimiPluginsStateSync, type KimiPluginSummary } from "./types.ts";

export const useKimiPluginSource = defineSetup((options: KimiPluginSourceOptions) => {
  registerKimiPluginSource(
    inject(ExtensionService),
    inject(KimiPluginRegistry),
    inject(SqliteService),
    inject(HarnessIdentityService),
    options,
  );
});

export const useKimiPluginsRpc = defineSetup(() => {
  const registry = inject(KimiPluginRegistry);
  const marketplace = getMarketplaceController(inject(SqliteService));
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
});

export const useKimiPluginsStateSync = defineSetup(() => {
  const registry = inject(KimiPluginRegistry);
  const marketplace = getMarketplaceController(inject(SqliteService));
  const summaries = new SyncedValueHost<Readonly<Record<string, KimiPluginSummary>>>(
    computed(() => {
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
    }),
  );
  const marketplaceConfig = new SyncedValueHost(marketplace.config);
  inject(StateSyncServerService).useHandlers(KimiPluginsStateSync, {
    summaries: () => summaries,
    marketplaceConfig: () => marketplaceConfig,
  });
});

export const useKimiPluginContributions = defineSetup(() => {
  const registry = inject(KimiPluginRegistry);
  inject(SessionRuntimeManager).hooks.setup.use((_, next) => {
    useSetup(() => {
      setupPluginSession(registry);
    });
    next();
  });
});

export const useKimiPluginAgentContributions = defineSetup(() => {
  setupPluginAgent(inject(KimiPluginRegistry));
});
