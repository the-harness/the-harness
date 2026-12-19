import { expect, it } from "vite-plus/test";
import type { ModelRequest } from "../../packages/model-provider/src/index.ts";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("replays DeepSeek thinking signatures only to their original provider and model", async () => {
  const modules = await createHarnessModules();
  try {
    const [deepseek, deepseekSetups, di, llm, modelApi, providers] = await Promise.all([
      modules.load<typeof import("../../packages/deepseek/src/index.ts")>(
        "/packages/deepseek/src/index.ts",
      ),
      modules.load<typeof import("../../packages/deepseek/src/setups.ts")>(
        "/packages/deepseek/src/setups.ts",
      ),
      modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      modules.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
      modules.load<typeof import("../../packages/model/src/index.ts")>(
        "/packages/model/src/index.ts",
      ),
      modules.load<typeof import("../../packages/model-provider/src/index.ts")>(
        "/packages/model-provider/src/index.ts",
      ),
    ]);
    const root = di.Scope.createRoot();
    try {
      root.provideAll([providers.ModelProviderManager]);
      const thinking = { type: "thinking", thinking: "Signed reasoning" };
      const signed = { ...thinking, signature: "fixture-signature" };
      const unsigned = { type: "thinking", thinking: "Unsigned reasoning" };
      const events = [
        { type: "content_block_start", index: 0, content_block: signed },
        { type: "content_block_stop", index: 0 },
        { type: "content_block_start", index: 1, content_block: unsigned },
        { type: "content_block_stop", index: 1 },
        { type: "message_stop" },
      ];
      const sseBody = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
      const requests: Array<{
        provider: string;
        model: string;
        messages: readonly { role: string; content: unknown }[];
      }> = [];
      for (const id of ["source", "destination"]) {
        root.setup(() =>
          deepseekSetups.useDeepSeekProvider({
            id,
            baseUrl: `https://${id}.invalid`,
            apiKey: "",
            models: ["shared", "alternate"].map((id) => ({
              ...deepseek.DEEPSEEK_DEFAULT_MODELS[0]!, id, maxTokens: 100,
            })),
            fetch: async (input, init) => {
              const request = new Request(input, init);
              if (request.method === "GET") return Response.json({ data: [] });
              expect(request.url).toBe(`https://${id}.invalid/anthropic/v1/messages`);
              requests.push({ ...(await request.json()), provider: id });
              return new Response(sseBody, { headers: { "content-type": "text/event-stream" } });
            },
          }),
        );
      }

      const service = root.get(providers.ModelProviderManager);
      const run = async (request: ModelRequest) => {
        const stream = service.getModelScope(request.model)!.get(modelApi.ModelService).stream(request);
        await Array.fromAsync(stream);
        const response = await stream.result();
        expect(response.stopReason).toBe("stop");
        return response.message;
      };
      const first = llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "First" })] });
      const reply = await run({ model: "source/shared", messages: [first] });
      expect(reply).toMatchObject({ provider: "source", model: "source/shared" });
      const next = llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "Next" })] });
      const messages = [first, reply, next];
      await run({ model: "source/shared", messages });
      await run({ model: "destination/shared", messages });
      await run({ model: "source/alternate", messages });

      const assistantContent = (index: number) =>
        requests[index]?.messages.find(({ role }) => role === "assistant")?.content;
      expect(requests.map(({ provider, model }) => [provider, model])).toEqual([
        ["source", "shared"],
        ["source", "shared"],
        ["destination", "shared"],
        ["source", "alternate"],
      ]);
      expect(assistantContent(1)).toEqual([signed, unsigned]);
      expect(assistantContent(2)).toEqual([thinking, unsigned]);
      expect(assistantContent(3)).toEqual([thinking, unsigned]);
    } finally {
      root.dispose();
    }
  } finally {
    await modules.close();
  }
});
