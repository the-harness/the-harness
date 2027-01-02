import { brand } from "@harness/brand";
import type { ModelId, ModelProviderId } from "@harness/model";
import { expect, it } from "vite-plus/test";
import * as agent from "../../packages/agent-loop/src/index.ts";
import * as agentSetups from "../../packages/agent-loop/src/setups.ts";
import * as context from "../../packages/context/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as linkedTree from "../../packages/linked-tree/src/index.ts";
import * as llm from "../../packages/llm/src/index.ts";
import * as mock from "../../packages/mock-llm/src/index.ts";
import * as modelProvider from "../../packages/model-provider/src/index.ts";
import * as selection from "../../packages/model-selection/src/index.ts";
import * as sqlite from "../../packages/sqlite/src/index.ts";
import * as modelInputModule from "../../packages/model-input/src/index.ts";

it("hands an in-flight step over to a hot-replaced AgentLoop without committing its draft", async () => {
  const gate = new mock.MockGate();
  const root = di.Scope.createRoot();
    try {
      root.provideAll([
        di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
        linkedTree.LinkedTree,
        modelProvider.ModelProviderManager,
      ]);
      const providerScope = root
        .get(modelProvider.ModelProviderManager)
        .createProviderScope(brand<ModelProviderId>("mock"));
      providerScope.provide(
        modelProvider.ModelProvider,
        di.createDescriptor(mock.ScriptedMockLlmProvider, {
          providerId: brand<ModelProviderId>("mock"),
          models: [{ id: "mock-model", name: "Mock" }],
          handler: async (ctx) => {
            if (ctx.callIndex > 0) return "fresh reply";
            ctx.text("partial");
            await ctx.flush();
            await gate.wait(ctx.signal);
            return "";
          },
        }),
      );
      const provider = providerScope.get(modelProvider.ModelProvider) as InstanceType<
        typeof mock.ScriptedMockLlmProvider
      >;

      const session = root.createChild({ id: "session" });
      session.provideAll([context.Context, selection.ModelSelectionService, modelInputModule.ModelInput, agent.AgentLoop]);
      await session.ready();
      session.get(selection.ModelSelectionService).select(brand<ModelId>("mock-model"));
      const transcript = session.get(context.Context);
      const input = llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "Go" })] });
      const queued = llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "More" })] });
      session.setup(() => agentSetups.useAgentLoop());
      transcript.pending.push(input);

      await gate.arrived;
      await expect
        .poll(() => transcript.pending.some((message) => agent.isInFlightDraft(message)))
        .toBe(true);
      expect(transcript.length).toBe(1);
      const draft = transcript.pending.find((message) => agent.isInFlightDraft(message));
      expect(draft).toBeInstanceOf(llm.AssistantMessage);
      transcript.pending.push(queued);

      class Replacement extends agent.AgentLoop {}
      expect(di.replaceService(agent.AgentLoop, Replacement)).toBe(1);
      await expect.poll(() => provider.requests.length).toBe(2);
      await expect.poll(() => session.get(agent.AgentLoop).isRunning.value).toBe(false);

      expect(provider.requests).toHaveLength(2);
      const text = (message: InstanceType<typeof llm.Message>) =>
        llm.extractText((message as InstanceType<typeof llm.ContentMessage>).content);
      // The replacement keeps the partial reply the retired run streamed and continues from it.
      expect(provider.requests[1]!.request.messages.map(text)).toEqual(["Go", "partial", "More"]);
      const entries = (await Array.fromAsync(transcript.readBackward())).reverse();
      expect(entries.map(({ message }) => text(message))).toEqual([
        "Go",
        "partial",
        "More",
        "fresh reply",
      ]);
      expect(entries[1]!.message.meta.get(llm.IncompleteField)).toBeInstanceOf(llm.AbortedErrorInfo);
      expect(transcript.pending).toEqual([]);
    } finally {
      gate.release();
      root.dispose();
    }
});
