import { AgentPresetRegistry, type AgentPresetId } from "@harness/agent-preset";
import { CurrentScope, inject, onServiceInit, type Scope } from "@harness/di";
import { SqliteService } from "@harness/sqlite";
import { computed, onScopeDispose, shallowReactive, shallowRef, type ShallowRef } from "reactivity";
import {
  AcpAgentSummarySchema,
  SaveAcpAgentSchema,
  type AcpAgentSummary,
  type SaveAcpAgent,
} from "./contract.ts";
import { findAcpCatalogTemplate } from "./catalog.ts";
import { getAcpCatalogIcon } from "./icons.ts";
import { useAcpAgentPreset } from "@harness/acp-coding-agent/setups";
import { configuredAcpAgentsTable } from "./schema.ts";

interface Registration {
  readonly scope: Scope;
  readonly state: ShallowRef<AcpAgentSummary | undefined>;
}

export class ConfiguredAcpAgents {
  private readonly scope = inject(CurrentScope);
  private readonly presets = inject(AgentPresetRegistry);
  private readonly sqlite = inject(SqliteService);
  private readonly registered = shallowReactive(new Map<AgentPresetId, Registration>());
  private disposed = false;
  readonly agents = computed<readonly AcpAgentSummary[]>(() =>
    [...this.registered.values()].flatMap(({ state }) => (state.value ? [state.value] : [])),
  );

  constructor() {
    onScopeDispose(() => {
      this.disposed = true;
      for (const entry of this.registered.values()) {
        entry.scope.dispose();
      }
      this.registered.clear();
    });

    onServiceInit(async () => {
      await this.sqlite.ensureTable(configuredAcpAgentsTable);
      if (this.disposed) return;
      const rows = await this.sqlite.read<{ configuration: string }>(
        "SELECT configuration FROM configured_acp_agents ORDER BY rowid",
      );
      if (this.disposed) return;
      for (const { configuration } of rows) {
        const summary = AcpAgentSummarySchema.parse(JSON.parse(configuration));
        this.applySummary(this.register(summary.id), summary);
      }
    });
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
      this.sqlite.write(
        `INSERT INTO configured_acp_agents (id, configuration) VALUES (?, ?)
           ON CONFLICT (id) DO UPDATE SET configuration = excluded.configuration`,
        parsed.id,
        JSON.stringify(summary),
      );
    } catch (error) {
      if (!existing) this.unregister(parsed.id, registration);
      throw error;
    }
    this.applySummary(registration, summary);
    return summary;
  }

  remove(id: AgentPresetId, revision: string): void {
    const entry = this.requireAgent(id, revision);
    this.sqlite.write("DELETE FROM configured_acp_agents WHERE id = ?", id);
    this.unregister(id, entry);
  }

  reset(id: AgentPresetId, revision: string): AcpAgentSummary {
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

  private register(id: AgentPresetId): Registration {
    const state = shallowRef<AcpAgentSummary | undefined>(undefined);
    const child = this.scope.createChild({ id: `acp-agent:${id}` });
    const entry: Registration = { scope: child, state };
    this.registered.set(id, entry);
    return entry;
  }

  private applySummary(entry: Registration, summary: AcpAgentSummary): void {
    entry.scope.setup(() => {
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

  private unregister(id: AgentPresetId, entry: Registration): void {
    entry.state.value = undefined;
    this.registered.delete(id);
    entry.scope.dispose();
  }

  private requireAgent(id: AgentPresetId, revision: string): Registration {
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
