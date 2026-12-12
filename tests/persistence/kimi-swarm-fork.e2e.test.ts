import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { brand } from "@harness/brand";
import { describe, expect, it } from "vite-plus/test";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";

function createTempDir(prefix: string): string {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  return mkdtempSync(join(artifacts, prefix));
}

describe("kimi-swarm context fork e2e", () => {
  it("persists and forks KimiSwarmService mode via Context BatchMeta", async () => {
    const directory = createTempDir("kimi-swarm-fork-");
    const dbPath = join(directory, "kimi-swarm-fork.db");
    const modules = await createHarnessModules();
    try {
      const [
        contextMod,
        di,
        llm,
        managerMod,
        slashMod,
        sqlite,
        subagentCoreMod,
        subagentSetups,
        subagentMod,
        swarmMod,
        trees,
      ] = await Promise.all([
        modules.load<typeof import("../../packages/context/src/index.ts")>(
          "/packages/context/src/index.ts",
        ),
        modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
        modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
        modules.load<typeof import("../../packages/session-manager/src/index.ts")>(
          "/packages/session-manager/src/index.ts",
        ),
        modules.load<typeof import("../../packages/slash-commands/src/index.ts")>(
          "/packages/slash-commands/src/index.ts",
        ),
        modules.load<typeof import("../../packages/sqlite/src/index.ts")>(
          "/packages/sqlite/src/index.ts",
        ),
        modules.load<typeof import("../../packages/subagent/src/index.ts")>(
          "/packages/subagent/src/index.ts",
        ),
        modules.load<typeof import("../../packages/subagent/src/setups.ts")>(
          "/packages/subagent/src/setups.ts",
        ),
        modules.load<typeof import("../../packages/kimi-subagent/src/index.ts")>(
          "/packages/kimi-subagent/src/index.ts",
        ),
        modules.load<typeof import("../../packages/kimi-swarm/src/index.ts")>(
          "/packages/kimi-swarm/src/index.ts",
        ),
        modules.load<typeof import("../../packages/linked-tree/src/index.ts")>(
          "/packages/linked-tree/src/index.ts",
        ),
      ]);

      const root = di.Scope.createRoot();
      root.provideAll([
        di.createDescriptor(sqlite.SqliteService, { path: dbPath }),
        trees.LinkedTree,
        managerMod.SessionManager,
        slashMod.SlashCommandRegistry,
      ]);
      root.setup(() => {
        subagentSetups.useSubagentSetupHook();
      });
      await root.ready();

      try {
        const manager = root.get(managerMod.SessionManager);
        const srcId = brand<SessionId>("src");
        await manager.create({ id: srcId });
        const srcScope = manager.sessions.get(srcId)!.scope;
        srcScope.provideAll([
          contextMod.Context,
          subagentCoreMod.SubagentService,
          subagentMod.KimiSubagentService,
          swarmMod.KimiSwarmService,
        ]);
        srcScope.setup(() => {
          const ctx = di.inject(contextMod.Context);
          const swarm = di.inject(swarmMod.KimiSwarmService);
          ctx.hooks.batch.use((messages, next) => {
            const batch = next(messages);
            batch.meta.set(swarmMod.KimiSwarmModeField, swarm.modeHost.value);
            return batch;
          });
        });
        await srcScope.ready();

        const srcContext = srcScope.get(contextMod.Context);
        const srcSwarm = srcScope.get(swarmMod.KimiSwarmService);

        // Batch 0: swarm inactive
        srcContext.pending.messages.push(
          llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "hello" })] }),
        );
        srcContext.batch();

        // Batch 1: enter swarm mode
        srcSwarm.enter("command");
        srcContext.pending.messages.push(
          llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "swarm" })] }),
        );
        srcContext.batch();

        // Uncommitted pending: exit swarm mode
        srcSwarm.exit();

        const openFork = async (id: string) => {
          const forkId = brand<SessionId>(id);
          await manager.create({ id: forkId });
          const scope = manager.sessions.get(forkId)!.scope;
          scope.provideAll([
            contextMod.Context,
            subagentCoreMod.SubagentService,
            subagentMod.KimiSubagentService,
            swarmMod.KimiSwarmService,
          ]);
          await scope.ready();
          return scope;
        };

        // Fork at Batch 0 -> inactive
        await srcContext.clone({ batchIndex: 0 }, "session:fork-before");
        const forkBefore = await openFork("fork-before");
        expect(forkBefore.get(swarmMod.KimiSwarmService).modeHost.value.active).toBe(false);
        forkBefore.dispose();

        // Fork at Batch 1 -> active ("command")
        await srcContext.clone({ batchIndex: 1 }, "session:fork-active");
        const forkActive = await openFork("fork-active");
        const activeMode = forkActive.get(swarmMod.KimiSwarmService).modeHost.value;
        expect(activeMode.active).toBe(true);
        expect(activeMode.trigger).toBe("command");
        forkActive.dispose();

        // Fork full context (including uncommitted pending.meta exit) -> inactive
        await srcContext.clone(undefined, "session:fork-exited");
        const forkExited = await openFork("fork-exited");
        expect(forkExited.get(swarmMod.KimiSwarmService).modeHost.value.active).toBe(false);
        forkExited.dispose();
      } finally {
        const db = root.get(sqlite.SqliteService);
        root.dispose();
        await db.close();
      }
    } finally {
      await modules.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
