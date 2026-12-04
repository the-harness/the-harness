import { AgentPresetRegistry } from "@harness/agent-preset";
import { CurrentScope, inject, type Scope } from "@harness/di";
import { RpcServerService } from "@harness/rpc";
import { SqliteService } from "@harness/sqlite";
import { StateSyncServerService, SyncedValueHost } from "@harness/state-sync";
import { computed, shallowReactive, shallowRef, type ShallowRef } from "reactivity";
import {
  AcpAgentsContract,
  AcpAgentsStateSyncContract,
  AcpAgentSummarySchema,
  SaveAcpAgentSchema,
  type AcpAgentSummary,
  type SaveAcpAgent,
} from "./contract.ts";
import { findAcpCatalogTemplate, resolveAcpCatalog } from "./catalog.ts";
import { getAcpCatalogIcon } from "./icons.ts";
import { fetchAcpQuota } from "./quota.ts";
import { useAcpAgentPreset } from "@harness/acp-coding-agent";

interface Registration {
  readonly scope: Scope;
  readonly state: ShallowRef<AcpAgentSummary | undefined>;
}

export class ConfiguredAcpAgents {
  private readonly scope = inject(CurrentScope);
  private readonly presets = inject(AgentPresetRegistry);
  private readonly sqlite = inject(SqliteService);
  private readonly registered = shallowReactive(new Map<string, Registration>());
  readonly agents = computed<readonly AcpAgentSummary[]>(() =>
    [...this.registered.values()].flatMap(({ state }) => (state.value ? [state.value] : [])),
  );

  constructor() {
    this.sqlite.createTable(
      "configured_acp_agents",
      "id TEXT PRIMARY KEY, configuration TEXT NOT NULL",
    );
    for (const { configuration } of this.sqlite.read<{ configuration: string }>(
      "SELECT configuration FROM configured_acp_agents ORDER BY rowid",
    )) {
      const summary = AcpAgentSummarySchema.parse(JSON.parse(configuration));
      this.applySummary(this.register(summary.id), summary);
    }
  }

  save(input: SaveAcpAgent): AcpAgentSummary {
    const parsed = SaveAcpAgentSchema.parse(input);
    const existing =
      parsed.revision === undefined ? undefined : this.requireAgent(parsed.id, parsed.revision);
    if (!existing && this.presets.presets.has(parsed.id)) {
      throw new Error(`An agent preset with the ID '${parsed.id}' already exists.`);
    }

    const summary: AcpAgentSummary = {
      id: parsed.id,
      name: parsed.name,
      description: parsed.description || undefined,
      command: parsed.command,
      args: parsed.args,
      env: parsed.env && Object.keys(parsed.env).length > 0 ? parsed.env : undefined,
      permissionMode: parsed.permissionMode,
      revision: crypto.randomUUID(),
    };

    const registration = existing ?? this.register(parsed.id);
    try {
      this.sqlite.write(() => [
        [
          `INSERT INTO configured_acp_agents (id, configuration) VALUES (?, ?)
           ON CONFLICT (id) DO UPDATE SET configuration = excluded.configuration`,
          parsed.id,
          JSON.stringify(summary),
        ],
      ]);
    } catch (error) {
      if (!existing) this.unregister(parsed.id, registration);
      throw error;
    }
    this.applySummary(registration, summary);
    return summary;
  }

  remove(id: string, revision: string): void {
    const entry = this.requireAgent(id, revision);
    this.sqlite.write(() => [["DELETE FROM configured_acp_agents WHERE id = ?", id]]);
    this.unregister(id, entry);
  }

  reset(id: string, revision: string): AcpAgentSummary {
    const template = findAcpCatalogTemplate(id);
    if (!template) {
      throw new Error(`ACP agent '${id}' is not a built-in catalog agent.`);
    }
    return this.save({
      id: template.id,
      name: template.name,
      description: template.description,
      command: template.command,
      args: template.args,
      env: template.env,
      permissionMode: template.permissionMode ?? "ask",
      revision,
    });
  }

  private register(id: string): Registration {
    const state = shallowRef<AcpAgentSummary | undefined>(undefined);
    const child = this.scope.createChild({ id: `acp-agent:${id}` });
    const entry: Registration = { scope: child, state };
    this.registered.set(id, entry);
    return entry;
  }

  private applySummary(entry: Registration, summary: AcpAgentSummary): void {
    // Dispose any previous preset registration in a sub-scope before re-registering.
    entry.scope.setup(() => {
      // Clear existing children if re-applying.
      for (const child of entry.scope.children.values()) {
        child.dispose();
      }
      const presetScope = entry.scope.createChild({ id: `preset:${summary.revision}` });
      presetScope.setup(() => {
        useAcpAgentPreset({
          id: summary.id,
          name: summary.name,
          description: summary.description ?? `ACP agent (${summary.command})`,
          icon: getAcpCatalogIcon(summary.id),
          command: summary.command,
          args: summary.args,
          env: summary.env,
          permissionMode: summary.permissionMode,
        });
      });
    });
    entry.state.value = summary;
  }

  private unregister(id: string, entry: Registration): void {
    entry.state.value = undefined;
    this.registered.delete(id);
    entry.scope.dispose();
  }

  private requireAgent(id: string, revision: string): Registration {
    const entry = this.registered.get(id);
    if (!entry?.state.value) {
      throw new Error(`ACP agent '${id}' was not found.`);
    }
    if (entry.state.value.revision !== revision) {
      throw new Error(`ACP agent '${id}' changed since you opened it. Reload and try again.`);
    }
    return entry;
  }
}

export function useAcpAgentHandlers(): void {
  const configured = inject(ConfiguredAcpAgents);
  const revision = new SyncedValueHost<string>(crypto.randomUUID());
  // Bump revision whenever configured agents change.
  const originalSave = configured.save.bind(configured);
  configured.save = (input) => {
    const result = originalSave(input);
    revision.value = crypto.randomUUID();
    return result;
  };
  const originalRemove = configured.remove.bind(configured);
  configured.remove = (id, rev) => {
    originalRemove(id, rev);
    revision.value = crypto.randomUUID();
  };

  inject(StateSyncServerService).useHandlers(AcpAgentsStateSyncContract, {
    revision: () => revision,
  });
  inject(RpcServerService).useHandlers(AcpAgentsContract, {
    list: () => configured.agents.value,
    catalog: () => resolveAcpCatalog(),
    save: (input) => configured.save(input),
    reset: ({ id, revision: rev }) => configured.reset(id, rev),
    remove: ({ id, revision: rev }) => configured.remove(id, rev),
    quota: ({ id }) => fetchAcpQuota(id, configured.agents.value.find((a) => a.id === id)),
  });
}

export * from "./catalog.ts";
export * from "./contract.ts";
