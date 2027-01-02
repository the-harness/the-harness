import { afterEach, describe, expect, it } from "vite-plus/test";
import { AgentPresetRegistry, type AgentPresetId } from "../../packages/agent-preset/src/index.ts";
import { brand } from "../../packages/brand/src/index.ts";
import { ConfiguredAcpAgents } from "../../packages/configured-acp-agents/src/index.ts";
import { createDescriptor, replaceService, Scope } from "../../packages/di/src/index.ts";
import { SqliteService } from "../../packages/sqlite/src/index.ts";

const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

describe("ConfiguredAcpAgents HMR / disposal scope cleanup", () => {
  it("disposes child acp-agent scopes on HMR replacement and unprovide", async () => {
    const scope = Scope.createRoot({ id: "web-server" });
    cleanups.push(() => {
      scope.dispose();
    });

    scope.provideAll([
      createDescriptor(SqliteService, { path: ":memory:" }),
      AgentPresetRegistry,
      ConfiguredAcpAgents,
    ]);
    await scope.ready();

    const first = scope.get(ConfiguredAcpAgents);
    const presets = scope.get(AgentPresetRegistry);
    const agentId = brand<AgentPresetId>("antigravity");

    first.save({
      id: agentId,
      name: "Antigravity",
      command: "antigravity-acp",
      args: [],
      permissionMode: "ask",
    });
    await scope.ready();

    expect(scope.children.has("acp-agent:antigravity")).toBe(true);
    expect(presets.presets.has(agentId)).toBe(true);
    expect(first.agents.value.map((a) => a.id)).toEqual(["antigravity"]);

    class ReloadedConfiguredAcpAgents extends ConfiguredAcpAgents {}
    expect(replaceService(ConfiguredAcpAgents, ReloadedConfiguredAcpAgents)).toBe(1);
    await scope.ready();

    const reloaded = scope.get(ConfiguredAcpAgents);
    expect(reloaded).not.toBe(first);
    expect(scope.children.has("acp-agent:antigravity")).toBe(true);
    expect(presets.presets.has(agentId)).toBe(true);
    expect(reloaded.agents.value.map((a) => a.id)).toEqual(["antigravity"]);

    scope.unprovide(ConfiguredAcpAgents);
    expect(scope.children.has("acp-agent:antigravity")).toBe(false);
    expect(presets.presets.has(agentId)).toBe(false);
  });
});
