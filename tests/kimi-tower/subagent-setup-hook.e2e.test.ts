import { brand } from "@harness/brand";
import type { KimiSubagentId } from "@harness/kimi-subagent";
import type { SessionId } from "@harness/session-manager/types";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

function createTempDir(prefix: string): string {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  return mkdtempSync(join(artifacts, prefix));
}

describe("kimi-tower setupSubagent hook", () => {
  it("runs setupSubagent with CurrentScope without throwing on Kimi subagent spawn", async () => {
    const dir = createTempDir("kimi-tower-subagent-setup-");
    const modules = await createHarnessModules();
    try {
      const [
        agentLoopMod,
        contextMod,
        contextSizeMod,
        cwdMod,
        di,
        kimiPresetMod,
        kimiSubagentMod,
        linkedTreeMod,
        mcpMod,
        modelProviderMod,
        modelSelectionMod,
        sessionDigestMod,
        sessionManagerMod,
        sessionManagerSetupsMod,
        skillsMod,
        slashCommandsMod,
        sqliteMod,
        stateSyncMod,
        streamMod,
        subagentMod,
        subagentSetupsMod,
        toolCallMod,
        transportMod,
        webSearchMod,
        rpcMod,
      ] = await Promise.all([
        modules.load<typeof import("../../packages/agent-loop/src/index.ts")>(
          "/packages/agent-loop/src/index.ts",
        ),
        modules.load<typeof import("../../packages/context/src/index.ts")>(
          "/packages/context/src/index.ts",
        ),
        modules.load<typeof import("../../packages/context-size/src/index.ts")>(
          "/packages/context-size/src/index.ts",
        ),
        modules.load<typeof import("../../packages/cwd/src/index.ts")>(
          "/packages/cwd/src/index.ts",
        ),
        modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
        modules.load<typeof import("../../packages/kimi-coding-agent/src/index.ts")>(
          "/packages/kimi-coding-agent/src/index.ts",
        ),
        modules.load<typeof import("../../packages/kimi-subagent/src/index.ts")>(
          "/packages/kimi-subagent/src/index.ts",
        ),
        modules.load<typeof import("../../packages/linked-tree/src/index.ts")>(
          "/packages/linked-tree/src/index.ts",
        ),
        modules.load<typeof import("../../packages/mcp/src/index.ts")>(
          "/packages/mcp/src/index.ts",
        ),
        modules.load<typeof import("../../packages/model-provider/src/index.ts")>(
          "/packages/model-provider/src/index.ts",
        ),
        modules.load<typeof import("../../packages/model-selection/src/index.ts")>(
          "/packages/model-selection/src/index.ts",
        ),
        modules.load<typeof import("../../packages/session-digest/src/index.ts")>(
          "/packages/session-digest/src/index.ts",
        ),
        modules.load<typeof import("../../packages/session-manager/src/index.ts")>(
          "/packages/session-manager/src/index.ts",
        ),
        modules.load<typeof import("../../packages/session-manager/src/setups.ts")>(
          "/packages/session-manager/src/setups.ts",
        ),
        modules.load<typeof import("../../packages/skills/src/index.ts")>(
          "/packages/skills/src/index.ts",
        ),
        modules.load<typeof import("../../packages/slash-commands/src/index.ts")>(
          "/packages/slash-commands/src/index.ts",
        ),
        modules.load<typeof import("../../packages/sqlite/src/index.ts")>(
          "/packages/sqlite/src/index.ts",
        ),
        modules.load<typeof import("../../packages/state-sync/src/index.ts")>(
          "/packages/state-sync/src/index.ts",
        ),
        modules.load<typeof import("../../packages/stream/src/index.ts")>(
          "/packages/stream/src/index.ts",
        ),
        modules.load<typeof import("../../packages/subagent/src/index.ts")>(
          "/packages/subagent/src/index.ts",
        ),
        modules.load<typeof import("../../packages/subagent/src/setups.ts")>(
          "/packages/subagent/src/setups.ts",
        ),
        modules.load<typeof import("../../packages/tool-call/src/index.ts")>(
          "/packages/tool-call/src/index.ts",
        ),
        modules.load<typeof import("../../packages/transport/src/index.ts")>(
          "/packages/transport/src/index.ts",
        ),
        modules.load<typeof import("../../packages/web-search/src/index.ts")>(
          "/packages/web-search/src/index.ts",
        ),
        modules.load<typeof import("../../packages/rpc/src/index.ts")>(
          "/packages/rpc/src/index.ts",
        ),
      ]);

      const root = di.Scope.createRoot();
      root.provideAll([
        di.createDescriptor(sqliteMod.SqliteService, { path: join(dir, "kimi.db") }),
        [transportMod.ServerTransport, transportMod.RootServerTransport],
        rpcMod.RpcServerService,
        streamMod.StreamServerService,
        stateSyncMod.StateSyncServerService,
        linkedTreeMod.LinkedTree,
        mcpMod.McpService,
        modelProviderMod.ModelProviderManager,
        webSearchMod.WebSearchService,
        sessionManagerMod.SessionManager,
        sessionDigestMod.SessionDigestStore,
      ]);

      let setupHookCalled = false;
      let resolvedChildToolCall: unknown;

      root.setup(() => {
        sessionManagerSetupsMod.useSessionTransportSetupHook();
        const manager = di.inject(sessionManagerMod.SessionManager);
        manager.hooks.setup.use(({ id }, next) => {
          di.useServices([
            di.createDescriptor(cwdMod.CwdService, dir),
            di.createDescriptor(sessionDigestMod.SessionDigestService, { id }),
            contextMod.Context,
            contextSizeMod.ContextSizeService,
            modelSelectionMod.ModelSelectionService,
            skillsMod.SkillsService,
            slashCommandsMod.SlashCommandRegistry,
            toolCallMod.ToolCallService,
            agentLoopMod.AgentLoop,
          ]);
          next();
        });
        subagentSetupsMod.useSubagentSetupHook();
      });

      await root.ready();

      try {
        const manager = root.get(sessionManagerMod.SessionManager);
        const digestStore = root.get(sessionDigestMod.SessionDigestStore);
        const preset = kimiPresetMod.createKimiCodingAgentPreset();

        const parentId = await manager.create({ id: brand<SessionId>("kimi-tower-parent") });
        const parentScope = manager.sessions.get(parentId)!.scope;
        parentScope.setup(() => {
          preset.prepare();
          const parentSubagents = di.inject(kimiSubagentMod.KimiSubagentService);
          parentSubagents.profiles.useProfile({
            name: "coder",
            description: "Test subagent profile",
            whenToUse: "Testing setupSubagent hook",
          });
          parentSubagents.hooks.setupSubagent.use((ctx, nextHook) => {
            di.useSetup(() => {
              setupHookCalled = true;
              resolvedChildToolCall = di.optionalInject(toolCallMod.ToolCallService);
              expect(ctx.agentId).toBe(brand<KimiSubagentId>("worker-1"));
            });
            nextHook();
          });
          preset.setup();
        });
        await parentScope.ready();

        const created = await parentScope.get(subagentMod.SubagentService).create({
          name: "worker-1",
          description: "Test Kimi subagent",
        });
        digestStore.get(created.id).set(kimiSubagentMod.KimiSubagentMetaField, {
          profileName: "coder",
        });

        const childScope = manager.sessions.get(created.id)!.scope;
        childScope.setup(() => {
          preset.prepare();
          preset.setup();
        });
        await childScope.ready();

        expect(setupHookCalled).toBe(true);
        expect(resolvedChildToolCall).toBe(childScope.get(toolCallMod.ToolCallService));
        expect(resolvedChildToolCall).not.toBe(parentScope.get(toolCallMod.ToolCallService));
      } finally {
        root.dispose();
      }
    } finally {
      await modules.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
