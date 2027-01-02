import { brand } from "@harness/brand";
import type { KimiSubagentId } from "@harness/kimi-subagent";
import type { SessionId } from "@harness/session-manager/types";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import * as agentLoopMod from "../../packages/agent-loop/src/index.ts";
import * as contextSizeMod from "../../packages/context-size/src/index.ts";
import * as contextMod from "../../packages/context/src/index.ts";
import * as cwdMod from "../../packages/cwd/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as kimiPresetMod from "../../packages/kimi-coding-agent/src/index.ts";
import * as kimiSubagentMod from "../../packages/kimi-subagent/src/index.ts";
import * as linkedTreeMod from "../../packages/linked-tree/src/index.ts";
import * as mcpMod from "../../packages/mcp/src/index.ts";
import * as modelProviderMod from "../../packages/model-provider/src/index.ts";
import * as modelSelectionMod from "../../packages/model-selection/src/index.ts";
import * as rpcMod from "../../packages/rpc/src/index.ts";
import * as sessionDigestMod from "../../packages/session-digest/src/index.ts";
import * as sessionManagerMod from "../../packages/session-manager/src/index.ts";
import * as sessionManagerSetupsMod from "../../packages/session-manager/src/setups.ts";
import * as skillsMod from "../../packages/skills/src/index.ts";
import * as slashCommandsMod from "../../packages/slash-commands/src/index.ts";
import * as sqliteMod from "../../packages/sqlite/src/index.ts";
import * as stateSyncMod from "../../packages/state-sync/src/index.ts";
import * as streamMod from "../../packages/stream/src/index.ts";
import * as subagentMod from "../../packages/subagent/src/index.ts";
import * as subagentSetupsMod from "../../packages/subagent/src/setups.ts";
import * as toolCallMod from "../../packages/tool-call/src/index.ts";
import * as transportMod from "../../packages/transport/src/index.ts";
import * as webSearchMod from "../../packages/web-search/src/index.ts";
import * as modelInputModule from "../../packages/model-input/src/index.ts";
function createTempDir(prefix: string): string {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  return mkdtempSync(join(artifacts, prefix));
}

describe("kimi-tower setupSubagent hook", () => {
  it("runs setupSubagent with CurrentScope without throwing on Kimi subagent spawn", async () => {
    const dir = createTempDir("kimi-tower-subagent-setup-");
    try {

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
            modelInputModule.ModelInput, agentLoopMod.AgentLoop,
          ]);
          next();
        });
        subagentSetupsMod.useSubagentSetupHook();
      });

      await root.ready();

      try {
        const manager = root.get(sessionManagerMod.SessionManager);
        const digestStore = root.get(sessionDigestMod.SessionDigestStore);
        const preset = kimiPresetMod.KimiCodingAgentPreset.create();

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
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
