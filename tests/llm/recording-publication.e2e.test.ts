import { expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("exports a complete recording when the result arrives before the remaining chunks are read", async () => {
  const harness = await createHarnessModules();
  try {
    const [di, llm, mock, modelApi, providers] = await Promise.all([
      harness.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      harness.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
      harness.load<typeof import("../../packages/mock-llm/src/index.ts")>(
        "/packages/mock-llm/src/index.ts",
      ),
      harness.load<typeof import("../../packages/model/src/index.ts")>(
        "/packages/model/src/index.ts",
      ),
      harness.load<typeof import("../../packages/model-provider/src/index.ts")>(
        "/packages/model-provider/src/index.ts",
      ),
    ]);
    const root = di.Scope.createRoot();
    const gate = new mock.MockGate();
    try {
      root.provideAll([providers.ModelProviderManager]);
      const manager = root.get(providers.ModelProviderManager);
      const service = root.get(providers.ModelProviderManager);
      const recording = new mock.LlmRecording();
      const exported: string[] = [];
      const inner = di.createDescriptor(mock.ScriptedMockLlmProvider, {
        chunkSize: 1,
        models: [{ id: "record-mock" }],
      });
      const source = manager.createProviderScope("record-source");
      source.provide(providers.ModelProvider,
        di.createDescriptor(mock.RecordingLlmProvider, inner, {
          recording,
          onRecord: (_entry, current) => exported.push(current.serialize()),
        }),
      );
      const recorder = source.get(providers.ModelProvider) as InstanceType<typeof mock.RecordingLlmProvider>;
      const scripted = recorder.inner as InstanceType<typeof mock.ScriptedMockLlmProvider>;
      scripted.enqueue(async (ctx) => {
        ctx.text("A");
        await ctx.flush();
        await gate.wait(ctx.signal);
        return "BC";
      });
      const messages = [
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "Record this turn" })] }),
      ];
      const stream = service
        .getModelScope("record-mock")!
        .get(modelApi.ModelService)
        .stream({ messages, usageSource: modelApi.UnknownModelUsageSource.create({}) });
      const iterator = stream[Symbol.asyncIterator]();
      let first = await iterator.next();
      while (!first.done && !(first.value instanceof llm.TextDeltaChunk)) first = await iterator.next();
      expect(first.value).toEqual(llm.TextDeltaChunk.create({ index: 0, delta: "A" }));
      await gate.arrived;
      const result = stream.result();
      gate.release();
      expect(llm.extractText((await result).message.content)).toBe("ABC");
      expect(exported).toHaveLength(1);

      const replay = manager.createProviderScope("replay");
      replay.provide(providers.ModelProvider,
        di.createDescriptor(mock.ReplayMockLlmProvider, {
          recording: exported[0]!,
          strategy: "sequential",
          models: [{ id: "replay-mock" }],
        }),
      );
      const replayed = await service
        .getModelScope("replay-mock")!
        .get(modelApi.ModelService)
        .stream({ messages, usageSource: modelApi.UnknownModelUsageSource.create({}) })
        .result();
      expect(llm.extractText(replayed.message.content)).toBe("ABC");

      const remaining = [];
      for (let step = await iterator.next(); !step.done; step = await iterator.next()) {
        if (step.value instanceof llm.TextDeltaChunk) remaining.push(step.value.delta);
      }
      expect(remaining).toEqual(["B", "C"]);
      expect(exported).toEqual([recording.serialize()]);
    } finally {
      gate.release();
      root.dispose();
    }
  } finally {
    await harness.close();
  }
});
