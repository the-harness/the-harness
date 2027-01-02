import { brand } from "../../packages/brand/src/index.ts";
import { expect, it } from "vite-plus/test";
import * as deepseek from "../../packages/deepseek/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as llm from "../../packages/llm/src/index.ts";
import * as providers from "../../packages/model-provider/src/index.ts";
import * as model from "../../packages/model/src/index.ts";

it("retires active and deferred DeepSeek model streams with their provider", async () => {
  const root = di.createRootScope();
    root.provide(providers.ModelProviderManager);
    let calls = 0;
    let canceled = false;
    try {
      const manager = root.get(providers.ModelProviderManager);
      const provider = deepseek.createDeepSeekProviderScope(manager, {
        catalogRefreshIntervalMs: false,
        fetch: async () => {
          calls++;
          return new Response(new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":"hello"}}\n\n'));
            },
            cancel() { canceled = true; },
          }));
        },
      });
      await provider.ready();
      const service = manager.getModelScope(brand("deepseek/deepseek-flash"))!.get(model.ModelService);
      const request = { messages: [llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "hello" })] })] };
      const deferred = service.stream(request);
      const active = service.stream(request);
      const iterator = active[Symbol.asyncIterator]();
      await iterator.next();
      const pending = iterator.next();
      await expect.poll(() => calls).toBe(1);
      provider.dispose();
      await Promise.allSettled([pending.then(async () => { while (!(await iterator.next()).done) {} }), (async () => { for await (const _ of deferred) {} })()]);
      await expect.poll(() => canceled).toBe(true);
      expect(calls).toBe(1);
      expect((await active.result()).error).toBeInstanceOf(llm.AbortedErrorInfo);
    } finally {
      root.dispose();
    }
});
