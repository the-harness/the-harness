import { expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

function sseStream(frames: readonly string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) {
        controller.enqueue(encoder.encode(frame));
      }
      controller.close();
    },
  });
}

it("fails DeepSeek stream when EOF occurs without message_stop or [DONE], and succeeds with either terminal frame", async () => {
  const harness = await createHarnessModules();
  try {
    const [deepseek, di, llm, modelApi, providers] = await Promise.all([
      harness.load<typeof import("../../packages/deepseek/src/index.ts")>(
        "/packages/deepseek/src/index.ts",
      ),
      harness.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      harness.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
      harness.load<typeof import("../../packages/model/src/index.ts")>(
        "/packages/model/src/index.ts",
      ),
      harness.load<typeof import("../../packages/model-provider/src/index.ts")>(
        "/packages/model-provider/src/index.ts",
      ),
    ]);

    const bodyFrames = [
      `data: ${JSON.stringify({ type: "message_start", message: { usage: { input_tokens: 1 } } })}\n\n`,
      `data: ${JSON.stringify({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } })}\n\n`,
      `data: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "partial reply" } })}\n\n`,
      `data: ${JSON.stringify({ type: "content_block_stop", index: 0 })}\n\n`,
    ];

    const runCase = async (frames: readonly string[], signal?: AbortSignal) => {
      const root = di.Scope.createRoot();
      root.provideAll([providers.ModelProviderManager]);
      try {
        const provider = root.get(providers.ModelProviderManager).createProviderScope("deepseek");
        provider.provide(
          di.createDescriptor(deepseek.DeepSeekLlmProvider, {
            fetch: async () =>
              new Response(sseStream(frames), {
                headers: { "content-type": "text/event-stream" },
              }),
          }),
        );
        const stream = root
          .get(providers.ModelProviderManager)
          .getModelScope("deepseek/deepseek-flash")!
          .get(modelApi.ModelService)
          .stream({
            messages: [
              llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "Hello" })] }),
            ],
            usageSource: modelApi.UnknownModelUsageSource.create({}),
            signal,
          });
        for await (const _chunk of stream) {
          // drain all chunks
        }
        return await stream.result();
      } finally {
        root.dispose();
      }
    };

    const truncated = await runCase(bodyFrames);
    expect(truncated.error).toBeInstanceOf(llm.UnknownErrorInfo);
    expect(truncated.error?.message).toContain("terminal frame");

    const withMessageStop = await runCase([
      ...bodyFrames,
      `data: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } })}\n\n`,
      `data: ${JSON.stringify({ type: "message_stop" })}\n\n`,
    ]);
    expect(withMessageStop.error).toBeUndefined();
    expect(withMessageStop.message.content).toEqual([llm.TextBlock.create({ text: "partial reply" })]);

    const withDone = await runCase([...bodyFrames, `data: [DONE]\n\n`]);
    expect(withDone.error).toBeUndefined();
    expect(withDone.message.content).toEqual([llm.TextBlock.create({ text: "partial reply" })]);

    const abortController = new AbortController();
    abortController.abort();
    const aborted = await runCase(bodyFrames, abortController.signal);
    expect(aborted.error).toBeInstanceOf(llm.AbortedErrorInfo);
  } finally {
    await harness.close();
  }
});
