import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("reports DeepSeek SSE failures through the model stream's terminal result", async () => {
  const modules = await createHarnessModules();
  const generationFailure = "The provider could not finish the response.";
  const waitingFailure = "The provider timed out waiting to start.";
  const text = [
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "answer" } },
    { type: "content_block_stop", index: 0 },
  ];
  const complete = [
    ...text,
    { type: "message_delta", delta: { stop_reason: "end_turn" } },
    { type: "message_stop" },
  ];
  let currentReply: readonly object[] = [
    ...text, { type: "error", error: { type: "api_error", message: generationFailure } },
  ];
  const server = createServer((request, response) => {
    request.resume();
    request.once("end", () => {
      if (request.method !== "POST" || request.url !== "/anthropic/v1/messages") {
        response.writeHead(404).end();
        return;
      }
      response.setHeader("content-type", "text/event-stream");
      for (const event of currentReply) {
        if ("type" in event) response.write(`event: ${event.type}\n`);
        response.write(`data: ${JSON.stringify(event)}\n\n`);
      }
      response.end();
    });
  });

  try {
    const [di, deepseek, deepseekSetups, modelApi, providers, llm] = await Promise.all([
      modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      modules.load<typeof import("../../packages/deepseek/src/index.ts")>(
        "/packages/deepseek/src/index.ts",
      ),
      modules.load<typeof import("../../packages/deepseek/src/setups.ts")>(
        "/packages/deepseek/src/setups.ts",
      ),
      modules.load<typeof import("../../packages/model/src/index.ts")>(
        "/packages/model/src/index.ts",
      ),
      modules.load<typeof import("../../packages/model-provider/src/index.ts")>(
        "/packages/model-provider/src/index.ts",
      ),
      modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
    ]);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const scope = di.Scope.createRoot();
    try {
      scope.provideAll([providers.ModelProviderManager]);
      scope.run(() =>
        deepseekSetups.useDeepSeekProvider({
          catalogRefreshIntervalMs: false,
          baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
          apiKey: "loopback-key",
          models: [{ ...deepseek.DEEPSEEK_DEFAULT_MODELS[0]!, id: "fixture-model" }],
        }),
      );
      const service = scope.get(providers.ModelProviderManager);
      const open = () =>
        service.getModelScope("deepseek/fixture-model")!.get(modelApi.ModelService).stream({
          messages: [
            llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "question" })] }),
          ],
          usageSource: modelApi.UnknownModelUsageSource.create({}),
        });

      const afterContent = open();
      const partial = await Array.fromAsync(afterContent);
      expect(partial.find((chunk) => chunk instanceof llm.TextDeltaChunk)).toEqual(
        llm.TextDeltaChunk.create({ index: 0, delta: "answer" }),
      );
      const failed = await afterContent.result();
      expect(failed).toMatchObject({
        stopReason: "error",
        error: { message: generationFailure },
        message: { content: [] },
      });
      expect(partial.at(-1)).toEqual(llm.StreamFinishChunk.create({ response: failed }));

      currentReply = [{ error: { message: waitingFailure } }];
      const beforeContent = open();
      const waiting = await Array.fromAsync(beforeContent);
      const timeout = await beforeContent.result();
      expect(timeout).toMatchObject({ stopReason: "error", error: { message: waitingFailure } });
      expect(waiting).toEqual([
        llm.StreamStartChunk.create(),
        llm.StreamFinishChunk.create({ response: timeout }),
      ]);

      currentReply = complete;
      const normal = open();
      await Array.fromAsync(normal);
      const result = await normal.result();
      expect(result.stopReason).toBe("stop");
      expect(llm.extractText(result.message.content)).toBe("answer");

      const canceled = open();
      for await (const chunk of canceled) {
        if (chunk instanceof llm.StreamStartChunk || chunk instanceof llm.BlockStartChunk) continue;
        expect(chunk).toBeInstanceOf(llm.TextDeltaChunk);
        break;
      }
      await expect(canceled.result()).resolves.toMatchObject({ stopReason: "aborted" });
    } finally {
      scope.dispose();
    }
  } finally {
    try {
      if (server.listening) {
        const closed = new Promise<void>((resolve) => server.close(() => resolve()));
        server.closeAllConnections();
        await closed;
      }
    } finally {
      await modules.close();
    }
  }
}, 20_000);
