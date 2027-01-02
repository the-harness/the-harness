import { expect, it } from "vite-plus/test";
import * as deepseek from "../../packages/deepseek/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as llm from "../../packages/llm/src/index.ts";
import * as mock from "../../packages/mock-llm/src/index.ts";
import * as providers from "../../packages/model-provider/src/index.ts";
import * as modelApi from "../../packages/model/src/index.ts";

it("cancels the DeepSeek response body when a caller stops consuming model chunks", async () => {
  const root = di.Scope.createRoot();
    root.provideAll([providers.ModelProviderManager]);
    let canceled = false;
    const payload = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            `data: ${JSON.stringify({
              type: "content_block_start",
              index: 0,
              content_block: { type: "text", text: "Partial reply" },
            })}\n\n`,
          ),
        );
      },
      cancel() {
        canceled = true;
      },
    });
    try {
      const provider = root.get(providers.ModelProviderManager).createProviderScope("deepseek");
      const inner = di.createDescriptor(deepseek.DeepSeekLlmProvider, {
        fetch: async () =>
          new Response(payload, { headers: { "content-type": "text/event-stream" } }),
      });
      const recording = new mock.LlmRecording();
      provider.provide(di.createDescriptor(mock.RecordingLlmProvider, inner, { recording }));
      const stream = root
        .get(providers.ModelProviderManager)
        .getModelScope("deepseek/deepseek-flash")!
        .get(modelApi.ModelService)
        .stream({
          messages: [llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "Hello" })] })],
          usageSource: modelApi.UnknownModelUsageSource.create({}),
      });

      const chunks = [];
      for await (const chunk of stream) {
        chunks.push(chunk);
        if (chunk instanceof llm.TextDeltaChunk) break;
      }
      const partial = [
        llm.TextStartChunk.create({ index: 0 }),
        llm.TextDeltaChunk.create({ index: 0, delta: "Partial reply" }),
      ];
      expect(chunks).toEqual([llm.StreamStartChunk.create(), ...partial]);
      await expect.poll(() => canceled).toBe(true);
      await expect(stream.result()).resolves.toMatchObject({
        error: expect.any(llm.AbortedErrorInfo),
      });
      expect(recording.entries).toMatchObject([{ stopReason: expect.any(llm.AbortedErrorInfo) }]);
      expect(recording.entries[0]!.chunks.map(({ chunk }) => chunk)).toEqual(partial);
    } finally {
      root.dispose();
    }
});
