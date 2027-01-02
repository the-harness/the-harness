import { expect, it } from "vite-plus/test";
import { createHttpFixtureServer } from "../helpers/test-lifecycle.ts";
import * as deepseek from "../../packages/deepseek/src/index.ts";
import * as deepseekSetups from "../../packages/deepseek/src/setups.ts";
import * as di from "../../packages/di/src/index.ts";
import * as llm from "../../packages/llm/src/index.ts";
import * as providers from "../../packages/model-provider/src/index.ts";
import * as modelApi from "../../packages/model/src/index.ts";

it("reports DeepSeek SSE failures through the model stream's terminal result", async () => {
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
  const { url } = await createHttpFixtureServer((request, response) => {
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

  const scope = di.Scope.createRoot();
  try {
    scope.provideAll([providers.ModelProviderManager]);
    scope.run(() =>
      deepseekSetups.useDeepSeekProvider({
        catalogRefreshIntervalMs: false,
        baseUrl: url,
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
}, 20_000);
