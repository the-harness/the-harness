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
    const [agent, context, di, llm, mock, models, selection, sqlite, trees] = await Promise.all([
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
      modules.load<typeof import("../../packages/model-provider/src/index.ts")>(
        "/packages/model-provider/src/index.ts",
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
    ]);

    const contextDescriptor = di.createDescriptor(context.Context, { id: "shared-conversation" });
    const open = () => {
      const scope = di.createRootScope();
      scope.provideAll([
        di.createDescriptor(sqlite.SqliteService, { path: join(directory, "context.db") }),
        trees.LinkedTree,
      ]);
      return scope;
    };
    const history = async (active: Context) =>
      (await Array.fromAsync(active.readBackward())).flatMap((batch) =>
        batch.messages.map((message) => message.id),
      );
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
        models.ModelProviderManager,
        llm.LlmService,
        di.createDescriptor(selection.ModelSelectionService, { provider: "mock", model: "mock" }),
      ]);
      writer.get(models.ModelProviderManager).create({ id: "mock" }).provide(
        llm.LlmProvider,
        di.createDescriptor(mock.ScriptedMockLlmProvider, async (ctx) => {
          if (ctx.callIndex === 0) {
            await olderGate.wait();
            return "Canceled reply";
          }
          await newGate.wait(ctx.signal);
          return "Replacement reply";
        }),
      );
      const start = (input: typeof olderInput) => {
        const scope = writer.createChild({ id: "conversation" });
        scope.provideAll([contextDescriptor, agent.AgentLoop]);
        const active = scope.get(context.Context);
        active.pending.push(input);
        return { scope, active, run: scope.get(agent.AgentLoop).run() };
      };
      const older = start(olderInput);
      try {
        await Promise.race([olderGate.arrived, older.run]);
        expect(olderGate.isWaiting).toBe(true);
        older.scope.dispose();
        const newer = start(newInput);
        try {
          await Promise.race([newGate.arrived, newer.run]);
          expect(newGate.isWaiting).toBe(true);
          olderGate.release();
          expect(await older.run).toBe("aborted");
          expect(await history(newer.active)).toEqual([newInput.id, olderInput.id]);

          newGate.release();
          expect(await newer.run).toBe("completed");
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
      reader.provide(contextDescriptor);
      const restored = reader.get(context.Context);
      expect(await history(restored)).toEqual([newInput.id, olderInput.id]);
      expect(
        restored.pending
          .filter((message) => message instanceof llm.AssistantMessage)
          .map((message) => llm.extractText(message.content)),
      ).toEqual(["Replacement reply"]);
    } finally {
      reader.dispose();
      await readerDb.close();
    }
  } finally {
    await modules.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
