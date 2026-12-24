import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import type { Context } from "../../packages/context/src/index.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("preserves a replacement run's batch when the old run settles", async () => {
  const modules = await createHarnessModules();
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  const directory = mkdtempSync(join(artifacts, "batch-rollback-owner-"));
  try {
    const [agent, context, di, llm, mock, selection, sqlite, trees, modelProvider] = await Promise.all([
      modules.load<typeof import("../../packages/agent-loop/src/index.ts")>(
        "/packages/agent-loop/src/index.ts",
      ),
      modules.load<typeof import("../../packages/context/src/index.ts")>(
        "/packages/context/src/index.ts",
      ),
      modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
      modules.load<typeof import("../../packages/mock-llm/src/index.ts")>(
        "/packages/mock-llm/src/index.ts",
      ),
      modules.load<typeof import("../../packages/model-selection/src/index.ts")>(
        "/packages/model-selection/src/index.ts",
      ),
      modules.load<typeof import("../../packages/sqlite/src/index.ts")>(
        "/packages/sqlite/src/index.ts",
      ),
      modules.load<typeof import("../../packages/linked-tree/src/index.ts")>(
        "/packages/linked-tree/src/index.ts",
      ),
      modules.load<typeof import("../../packages/model-provider/src/index.ts")>(
        "/packages/model-provider/src/index.ts",
      ),
    ]);

    const open = () => {
      const scope = di.Scope.createRoot();
      scope.provideAll([
        di.createDescriptor(sqlite.SqliteService, { path: join(directory, "context.db") }),
        trees.LinkedTree,
      ]);
      return scope;
    };
    const history = async (active: Context) =>
      (await Array.fromAsync(active.readBackward())).reverse().map(({ message }) => message.id);
    const question = (text: string) =>
      llm.UserMessage.create({ content: [llm.TextBlock.create({ text })] });
    const olderInput = question("Old turn");
    const newInput = question("Replacement turn");
    const olderGate = new mock.MockGate();
    const newGate = new mock.MockGate();
    const writer = open();
    const writerDb = writer.get(sqlite.SqliteService);
    try {
      writer.provideAll([
        modelProvider.ModelProviderManager,
        selection.ModelSelectionService,
      ]);
      writer.get(selection.ModelSelectionService).select("mock");
      writer
        .get(modelProvider.ModelProviderManager)
        .createProviderScope("mock")
        .provide(
          modelProvider.ModelProvider,
          di.createDescriptor(mock.ScriptedMockLlmProvider, async (ctx) => {
            if (ctx.callIndex === 0) {
              await olderGate.wait();
              return "Canceled reply";
            }
            await newGate.wait(ctx.signal);
            return "Replacement reply";
          }),
        );
      const start = async (input: typeof olderInput) => {
        const scope = writer.createChild({ id: "shared-conversation" });
        scope.provideAll([context.Context, agent.AgentLoop]);
        await scope.ready();
        const active = scope.get(context.Context);
        active.pending.push(input);
        return { scope, active, run: scope.get(agent.AgentLoop).run() };
      };
      const older = await start(olderInput);
      try {
        await Promise.race([olderGate.arrived, older.run]);
        expect(olderGate.isWaiting).toBe(true);
        older.scope.dispose();
        const newer = await start(newInput);
        try {
          await Promise.race([newGate.arrived, newer.run]);
          expect(newGate.isWaiting).toBe(true);
          olderGate.release();
          await older.run;
          expect(await history(newer.active)).toEqual([olderInput.id, newInput.id]);

          newGate.release();
          await newer.run;
        } finally {
          newGate.release();
          await newer.run.catch(() => {});
        }
      } finally {
        olderGate.release();
        await older.run.catch(() => {});
      }
    } finally {
      writer.dispose();
      await writerDb.close();
    }

    const reader = open();
    const readerDb = reader.get(sqlite.SqliteService);
    try {
      const readerScope = reader.createChild({ id: "shared-conversation" });
      readerScope.provide(context.Context);
      await readerScope.ready();
      const restored = readerScope.get(context.Context);
      expect((await history(restored)).slice(0, 2)).toEqual([olderInput.id, newInput.id]);
      expect(restored.length).toBe(3);
      expect(restored.head).toBeInstanceOf(llm.AssistantMessage);
      expect(llm.extractText((restored.head as InstanceType<typeof llm.AssistantMessage>).content)).toBe(
        "Replacement reply",
      );
      expect(restored.pending).toEqual([]);
    } finally {
      reader.dispose();
      await readerDb.close();
    }
  } finally {
    await modules.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
