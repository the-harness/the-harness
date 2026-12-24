import { brand } from "@harness/brand";
import type { KimiSubagentId } from "@harness/kimi-subagent";
import { TextBlock, ToolCallBlock } from "@harness/llm";
import type { SessionId } from "@harness/session-manager/types";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

function createTempGitRepo(prefix: string): string {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  const dir = mkdtempSync(join(artifacts, prefix));
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Test User"], { cwd: dir, stdio: "ignore" });
  writeFileSync(join(dir, "README.md"), "hello\n", "utf8");
  execFileSync("git", ["add", "README.md"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init"], { cwd: dir, stdio: "ignore" });
  return dir;
}

describe("kimi-tower TowerExec", () => {
  it("exposes only TowerExec and runs orchestration scripts in QuickJS-WASM", async () => {
    const dir = createTempGitRepo("kimi-tower-exec-");
    const modules = await createHarnessModules();
    try {
      const [
        agentLoopMod,
        contextMod,
        contextSizeMod,
        cwdMod,
        di,
        fsMod,
        fsNodeMod,
        harnessIdentityMod,
        kimiPresetMod,
        kimiTowerMod,
        linkedTreeMod,
        mcpMod,
        modelProviderMod,
        modelSelectionMod,
        rpcMod,
        sessionDigestMod,
        sessionManagerMod,
        sessionManagerSetupsMod,
        skillsMod,
        slashCommandsMod,
        sqliteMod,
        stateSyncMod,
        streamMod,
        subagentSetupsMod,
        toolCallMod,
        transportMod,
        webSearchMod,
      ] = await Promise.all([
        modules.load<typeof import("../../packages/agent-loop/src/index.ts")>("/packages/agent-loop/src/index.ts"),
        modules.load<typeof import("../../packages/context/src/index.ts")>("/packages/context/src/index.ts"),
        modules.load<typeof import("../../packages/context-size/src/index.ts")>("/packages/context-size/src/index.ts"),
        modules.load<typeof import("../../packages/cwd/src/index.ts")>("/packages/cwd/src/index.ts"),
        modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
        modules.load<typeof import("../../packages/fs/src/index.ts")>("/packages/fs/src/index.ts"),
        modules.load<typeof import("../../packages/fs-node/src/index.ts")>("/packages/fs-node/src/index.ts"),
        modules.load<typeof import("../../packages/harness-identity/src/index.ts")>("/packages/harness-identity/src/index.ts"),
        modules.load<typeof import("../../packages/kimi-coding-agent/src/index.ts")>("/packages/kimi-coding-agent/src/index.ts"),
        modules.load<typeof import("../../packages/kimi-tower/src/index.ts")>("/packages/kimi-tower/src/index.ts"),
        modules.load<typeof import("../../packages/linked-tree/src/index.ts")>("/packages/linked-tree/src/index.ts"),
        modules.load<typeof import("../../packages/mcp/src/index.ts")>("/packages/mcp/src/index.ts"),
        modules.load<typeof import("../../packages/model-provider/src/index.ts")>("/packages/model-provider/src/index.ts"),
        modules.load<typeof import("../../packages/model-selection/src/index.ts")>("/packages/model-selection/src/index.ts"),
        modules.load<typeof import("../../packages/rpc/src/index.ts")>("/packages/rpc/src/index.ts"),
        modules.load<typeof import("../../packages/session-digest/src/index.ts")>("/packages/session-digest/src/index.ts"),
        modules.load<typeof import("../../packages/session-manager/src/index.ts")>("/packages/session-manager/src/index.ts"),
        modules.load<typeof import("../../packages/session-manager/src/setups.ts")>("/packages/session-manager/src/setups.ts"),
        modules.load<typeof import("../../packages/skills/src/index.ts")>("/packages/skills/src/index.ts"),
        modules.load<typeof import("../../packages/slash-commands/src/index.ts")>("/packages/slash-commands/src/index.ts"),
        modules.load<typeof import("../../packages/sqlite/src/index.ts")>("/packages/sqlite/src/index.ts"),
        modules.load<typeof import("../../packages/state-sync/src/index.ts")>("/packages/state-sync/src/index.ts"),
        modules.load<typeof import("../../packages/stream/src/index.ts")>("/packages/stream/src/index.ts"),
        modules.load<typeof import("../../packages/subagent/src/setups.ts")>("/packages/subagent/src/setups.ts"),
        modules.load<typeof import("../../packages/tool-call/src/index.ts")>("/packages/tool-call/src/index.ts"),
        modules.load<typeof import("../../packages/transport/src/index.ts")>("/packages/transport/src/index.ts"),
        modules.load<typeof import("../../packages/web-search/src/index.ts")>("/packages/web-search/src/index.ts"),
      ]);

      const root = di.Scope.createRoot();
      root.provideAll([
        di.createDescriptor(sqliteMod.SqliteService, { path: join(dir, "kimi.db") }),
        di.createDescriptor(fsNodeMod.NodeFsService, { overrideId: `fsi_test_${crypto.randomUUID()}` }),
        fsMod.FsService,
        harnessIdentityMod.HarnessIdentityService,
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
        const preset = kimiPresetMod.createKimiCodingAgentPreset();
        const sessionId = await manager.create({ id: brand<SessionId>("kimi-tower-exec-session") });
        const scope = manager.sessions.get(sessionId)!.scope;

        scope.setup(() => {
          preset.prepare();
          preset.setup();
        });
        await scope.ready();

        const tower = scope.get(kimiTowerMod.KimiTowerService);
        const toolCall = scope.get(toolCallMod.ToolCallService);

        await tower.enter("main");

        const towerToolNames = toolCall.tools
          .map((t) => t.name)
          .filter((name) => name.startsWith("Tower"));
        expect(towerToolNames).toEqual(["TowerExec"]);

        const call = ToolCallBlock.create({
          id: "tc-tower-exec-1",
          name: "TowerExec",
          arguments: JSON.stringify({
            code: `
              const initRes = await tower.init({ base: "main" });
              const planRes = await tower.plan({
                missions: [
                  { title: "alpha-task", scope: ["src/**"], tasks: ["do work"] }
                ]
              });
              const status = await tower.status();
              const mergeBlocked = await tower.merge({ branch: status.missions[0].branch });
              console.log("planned:", status.missionCounts.open, "mergeOk:", mergeBlocked.ok);
              return { initOk: initRes.ok, planOk: planRes.ok, missionId: status.missions[0].id };
            `,
          }),
        });

        const [result] = await toolCall.execute([call]);
        expect(result).toBeDefined();
        expect(result!.isError).toBe(false);
        const text = result!.content
          .filter((b): b is TextBlock => "text" in b && typeof b.text === "string")
          .map((b) => b.text)
          .join("\n");
        expect(text).toContain("planned: 1 mergeOk: false");
        expect(text).toContain('"initOk": true');
        expect(text).toContain('"planOk": true');
        expect(text).toContain('"missionId": "M1"');

        // Verify worker TowerExec hides main-only methods (e.g. tower.init)
        const workerToolsMod = await modules.load<typeof import("../../packages/kimi-tower/src/tools.ts")>(
          "/packages/kimi-tower/src/tools.ts",
        );
        const workerScope = di.Scope.createRoot();
        workerScope.provide(toolCallMod.ToolCallService);
        await workerScope.ready();
        try {
          workerScope.setup(() => {
            workerToolsMod.registerTowerWorkerTools(
              tower,
              di.inject(toolCallMod.ToolCallService),
              brand<KimiSubagentId>("worker-1"),
            );
          });
          const workerToolCall = workerScope.get(toolCallMod.ToolCallService);
          expect(workerToolCall.tools.map((t) => t.name)).toEqual(["TowerExec"]);
          const [workerRes] = await workerToolCall.execute([
            ToolCallBlock.create({
              id: "tc-worker-exec-1",
              name: "TowerExec",
              arguments: JSON.stringify({ code: "return typeof tower.init;" }),
            }),
          ]);
          expect(workerRes).toBeDefined();
          expect(workerRes!.isError).toBe(false);
          const workerText = workerRes!.content
            .filter((b): b is TextBlock => "text" in b && typeof b.text === "string")
            .map((b) => b.text)
            .join("\n");
          expect(workerText).toContain("return: undefined");
        } finally {
          workerScope.dispose();
        }
      } finally {
        root.dispose();
      }
    } finally {
      await modules.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
