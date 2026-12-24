import { brand } from "../../packages/brand/src/index.ts";
import { expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("retires active and deferred DeepSeek model streams with their provider", async () => {
  const harness = await createHarnessModules();
  try {
    const [di, providers, deepseek, model, llm] = await Promise.all([
      harness.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      harness.load<typeof import("../../packages/model-provider/src/index.ts")>("/packages/model-provider/src/index.ts"),
      harness.load<typeof import("../../packages/deepseek/src/index.ts")>("/packages/deepseek/src/index.ts"),
      harness.load<typeof import("../../packages/model/src/index.ts")>("/packages/model/src/index.ts"),
      harness.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
    ]);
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
  } finally {
    await harness.close();
  }
});
