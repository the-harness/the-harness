import { brand } from "@harness/brand";
import type { ModelId, ModelProviderId } from "@harness/model";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("preserves positive, zero, and missing DeepSeek reply measurements after SQLite reopen", async () => {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  const directory = mkdtempSync(join(artifacts, "reply-measurements-"));
  const harness = await createHarnessModules();
  try {
    const [loopApi, contextApi, sizeApi, setups, di, treeApi, llm, deepseek, providers, selection, sqlite] = await Promise.all([
      harness.load<typeof import("../../packages/agent-loop/src/index.ts")>("/packages/agent-loop/src/index.ts"),
      harness.load<typeof import("../../packages/context/src/index.ts")>("/packages/context/src/index.ts"),
      harness.load<typeof import("../../packages/context-size/src/index.ts")>("/packages/context-size/src/index.ts"),
      harness.load<typeof import("../../packages/context-size/src/setups.ts")>("/packages/context-size/src/setups.ts"),
      harness.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      harness.load<typeof import("../../packages/linked-tree/src/index.ts")>("/packages/linked-tree/src/index.ts"),
      harness.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
      harness.load<typeof import("../../packages/deepseek-llm/src/index.ts")>("/packages/deepseek-llm/src/index.ts"),
      harness.load<typeof import("../../packages/model-provider/src/index.ts")>("/packages/model-provider/src/index.ts"),
      harness.load<typeof import("../../packages/model-selection/src/index.ts")>("/packages/model-selection/src/index.ts"),
      harness.load<typeof import("../../packages/sqlite/src/index.ts")>("/packages/sqlite/src/index.ts"),
    ]);
    const outputs = [7, 0, undefined];
    let turn = 0;
    const open = async () => {
      const root = di.createRootScope();
      root.provideAll([
        treeApi.LinkedTree, providers.ModelProviderManager,
        di.createDescriptor(sqlite.SqliteService, { path: join(directory, "history.sqlite") }),
      ]);
      const provider = root
        .get(providers.ModelProviderManager)
        .createProviderScope(brand<ModelProviderId>("deepseek"));
      provider.provide(providers.ModelProvider, di.createDescriptor(deepseek.DeepSeekLlmProvider, {
        fetch: async () => {
          const output = outputs[turn++];
          const events = [
            { type: "message_start", message: { usage: { input_tokens: 100_000, cache_read_input_tokens: 200_000 } } },
            { type: "content_block_start", index: 0, content_block: { type: "text", text: "reply text" } },
            { type: "content_block_stop", index: 0 },
            { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: output === undefined ? {} : { output_tokens: output } },
            { type: "message_stop" },
          ];
          return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""));
        },
      }));
      const agent = root.createChild({ id: "session" });
      agent.provideAll([loopApi.AgentLoop, contextApi.Context, sizeApi.ContextSizeService, selection.ModelSelectionService]);
      agent.setup(setups.useContextSize);
      await root.ready();
      await agent.ready();
      agent.get(selection.ModelSelectionService).select(brand<ModelId>("deepseek/deepseek-flash"));
      return { root, agent, database: root.get(sqlite.SqliteService) };
    };
    const check = async (agent: Awaited<ReturnType<typeof open>>["agent"]) => {
      const messages = [...agent.get(contextApi.Context).pending];
      for await (const { message } of agent.get(contextApi.Context).readBackward()) messages.push(message);
      const replies = messages.filter((message) => message instanceof llm.AssistantMessage);
      expect(replies).toHaveLength(3);
      expect(replies.map((message) => message.meta.get(sizeApi.MeasuredOutputField)).sort()).toEqual([0, 7, undefined]);
      const size = agent.get(sizeApi.ContextSizeService);
      for (const reply of replies) {
        const measured = reply.meta.get(sizeApi.MeasuredOutputField);
        if (measured !== undefined) expect(size.sizeOf(reply)).toBe(measured);
        else expect(size.sizeOf(reply)).toBe(7);
      }
    };
    const first = await open();
    try {
      const loop = first.agent.get(loopApi.AgentLoop);
      const usages: Array<number | undefined> = [];
      first.agent.setup(() => loop.hooks.handleOutput.use(({ response }, next) => {
        usages.push(response.usage?.get(llm.OutputTokensField));
        return next();
      }));
      for (const _ of outputs) {
        first.agent.get(contextApi.Context).pending.push(llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "hello" })] }));
        await loop.run();
      }
      expect(usages).toEqual(outputs);
      await check(first.agent);
      first.agent.get(contextApi.Context).commit();
      await first.database.flush();
    } finally {
      first.root.dispose();
      await first.database.close();
    }
    const reopened = await open();
    try { await check(reopened.agent); }
    finally { reopened.root.dispose(); await reopened.database.close(); }
  } finally {
    await harness.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
