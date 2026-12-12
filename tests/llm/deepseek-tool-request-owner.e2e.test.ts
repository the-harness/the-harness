import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("retires outstanding and queued DeepSeek tool requests with their provider", async () => {
  const harness = await createHarnessModules();
  const searchPath = "/v1/tools/search";
  const speechPath = "/v1/tools/tts";
  const closed = new Set<string>();
  const oldRequests: string[] = [];
  const replies: Record<string, unknown> = {
    [searchPath]: { results: [{ url: "https://example.test", title: "current" }] },
    "/anthropic/v1/messages": { content: [] },
    "/v1/tools/fetch": { title: "current", content: "page" },
    "/v1/tools/asr": { text: "transcription" },
    "/v1/tools/ocr": { id: "current", pages: [{ text: "scan" }] },
  };
  const http = createServer((request, response) => {
    request.resume();
    const path = request.url ?? "";
    if (request.headers.authorization === "Bearer previous-provider") {
      oldRequests.push(path);
      response.once("close", () => closed.add(path));
      if (path === speechPath) {
        response.setHeader("content-type", "application/octet-stream");
        response.write(Buffer.from([1]));
      }
      return;
    }
    if (path === speechPath) {
      response.setHeader("content-type", "application/octet-stream");
      response.end(Buffer.from([2]));
      return;
    }
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify(replies[path]));
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  try {
    const [di, models, deepseek, deepseekSetups] = await Promise.all([
      harness.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      harness.load<typeof import("../../packages/model-provider/src/index.ts")>(
        "/packages/model-provider/src/index.ts",
      ),
      harness.load<typeof import("../../packages/deepseek/src/index.ts")>(
        "/packages/deepseek/src/index.ts",
      ),
      harness.load<typeof import("../../packages/deepseek/src/setups.ts")>(
        "/packages/deepseek/src/setups.ts",
      ),
    ]);
    const baseUrl = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
    const root = di.Scope.createRoot();
    root.provide(models.ModelProviderManager);
    const createProvider = (apiKey: string) => {
      root.run(() => deepseekSetups.useDeepSeekProvider({ id: "test", baseUrl, apiKey, catalogRefreshIntervalMs: false }));
      return root.get(models.ModelProviderManager).providers.get("test")!;
    };
    const previous = createProvider("previous-provider");
    previous.provide(
      di.createDescriptor(deepseek.DeepSeekWebSearchProvider, { baseUrl, requestsPerSecond: 1 }),
    );
    const web = previous.get(deepseek.DeepSeekWebSearchProvider);
    const caller = new AbortController();
    const { signal } = caller;
    const attachment = { data: new Uint8Array([42]), filename: "scan.png", mimeType: "image/png" };
    const actions = Promise.allSettled([
      web.search({ query: "active", signal }),
      web.search({ query: "messages", mode: "messages-server-tool", signal }),
      web.fetch("https://example.test", signal),
      previous.get(deepseek.DeepSeekAsrService).transcribe({ data: attachment.data, signal }),
      previous.get(deepseek.DeepSeekOcrService).recognize({ ...attachment, signal }),
    ]);
    try {
      const audio = await previous.get(deepseek.DeepSeekTtsService).synthesize({ text: "old", signal });
      const reader = audio.getReader();
      expect(await reader.read()).toEqual({ done: false, value: new Uint8Array([1]) });
      await expect.poll(() => oldRequests.length).toBe(6);

      // Advance the rate-limit clock past the first search's slot so the next search
      // takes a fresh slot in this tick and the one after is certain to wait the full window.
      const realNow = performance.now.bind(performance);
      const advancedNow = realNow() + 2_000;
      performance.now = () => advancedNow;
      const held = web.search({ query: "held", signal });
      let queuedSettled = false;
      const queued = web.search({ query: "queued", signal }).finally(() => {
        queuedSettled = true;
      });
      const tail = Promise.allSettled([held, queued, reader.read()]);
      previous.dispose();
      performance.now = realNow;
      await expect.poll(() => closed.size, { timeout: 700 }).toBe(6);
      await expect.poll(() => queuedSettled, { timeout: 700 }).toBe(true);
      const abortResult = {
        status: "rejected",
        reason: expect.objectContaining({ name: "AbortError" }),
      };
      expect(await actions).toEqual(Array.from({ length: 5 }, () => abortResult));
      expect(await tail).toEqual([abortResult, abortResult, abortResult]);
      expect(oldRequests.filter((path) => path === searchPath)).toHaveLength(1);
      expect(signal.aborted).toBe(false);

      await expect(web.fetch("https://example.test", signal)).rejects.toMatchObject({
        name: "AbortError",
      });
      const current = createProvider("current-provider");
      await expect(
        current.get(deepseek.DeepSeekWebSearchProvider).search({ query: "current", signal }),
      ).resolves.toMatchObject([{ url: "https://example.test", title: "current" }]);
      const freshAudio = await current.get(deepseek.DeepSeekTtsService).synthesize({ text: "new" });
      expect(await freshAudio.getReader().read()).toEqual({
        done: false,
        value: new Uint8Array([2]),
      });
    } finally {
      caller.abort();
      root.dispose();
      await actions;
    }
  } finally {
    await new Promise<void>((resolve) => {
      http.close(() => resolve());
      http.closeAllConnections();
    });
    await harness.close();
  }
});
