import { brand } from "../../packages/brand/src/index.ts";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("bounds serialized image payloads and image-specific retries at the HTTP boundary", async () => {
  const harness = await createHarnessModules();
  const retry = await harness.load<typeof import("../../packages/llm-retry/src/index.ts")>("/packages/llm-retry/src/index.ts");
  const llm = await harness.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts");
  const received: string[] = [];
  let rejection: { status: number; message: string } | undefined;
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    received.push(Buffer.concat(chunks).toString());
    if (rejection) {
      response.writeHead(rejection.status, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: rejection.message } }));
    } else response.end("ok");
  });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const send = (body: string) => fetch(url, { method: "POST", body });
    const image = (size: number) => ({ type: "image", source: { type: "base64", media_type: "image/png", data: "a".repeat(size) } });
    const original = JSON.stringify({ messages: [{ role: "user", content: [{ type: "text", text: "retain text" }, image(14 * 1024 ** 2), image(13 * 1024 ** 2)] }] });
    await retry.requestWithImageBudget(original, send);
    expect(Buffer.byteLength(received[0]!)).toBeLessThanOrEqual(15 * 1024 ** 2);
    const trimmed = JSON.parse(received[0]!);
    expect(trimmed.messages[0].content[0].text).toBe("retain text");
    expect(trimmed.messages[0].content[1].text).toContain("$.messages[0].content[1]");
    expect(trimmed.messages[0].content[2].type).toBe("image");
    expect(JSON.parse(original).messages[0].content[1].type).toBe("image");

    const small = JSON.stringify({ input: [{ role: "user", content: [{ type: "input_image", image_url: "data:image/png;base64,AAAA" }] }] });
    rejection = { status: 400, message: "invalid image format" };
    received.length = 0;
    expect((await retry.requestWithImageBudget(small, send)).status).toBe(400);
    expect(received).toHaveLength(2);
    expect(JSON.parse(received[1]!).input[0].content[0]).toMatchObject({ type: "input_text" });

    rejection = { status: 413, message: "request too large" };
    received.length = 0;
    await retry.requestWithImageBudget(small, send);
    expect(received).toHaveLength(2);

    rejection = { status: 400, message: "invalid tool schema" };
    received.length = 0;
    await retry.requestWithImageBudget(small, send);
    expect(received).toEqual([small]);

    rejection = undefined;
    received.length = 0;
    const textOnly = JSON.stringify({ messages: [{ role: "user", content: "x".repeat(26 * 1024 ** 2) }] });
    await retry.requestWithImageBudget(textOnly, send);
    expect(received).toEqual([textOnly]);
    const tooMuchText = JSON.stringify({ messages: [{ role: "user", content: [{ type: "text", text: "x".repeat(26 * 1024 ** 2) }, image(1)] }] });
    await expect(retry.requestWithImageBudget(tooMuchText, send)).rejects.toMatchObject({
      info: expect.any(llm.ImagePayloadErrorInfo),
    });
    expect(received).toHaveLength(1);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await harness.close();
  }
}, 20_000);

it("applies the image budget through the DeepSeek model service and preserves typed failures", async () => {
  const harness = await createHarnessModules();
  try {
    const [di, deepseek, llm, model, providers] = await Promise.all([
      harness.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      harness.load<typeof import("../../packages/deepseek-llm/src/index.ts")>("/packages/deepseek-llm/src/index.ts"),
      harness.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
      harness.load<typeof import("../../packages/model/src/index.ts")>("/packages/model/src/index.ts"),
      harness.load<typeof import("../../packages/model-provider/src/index.ts")>("/packages/model-provider/src/index.ts"),
    ]);
    const root = di.createRootScope({ id: "image-provider" });
    const received: string[] = [];
    try {
      root.provide(di.createDescriptor(deepseek.DeepSeekLlmProvider, {
        baseUrl: "https://fixture.invalid",
        preferFilesApi: false,
        models: [{ id: "vision", contextWindow: 128_000, maxTokens: 100, reasoning: false,
          inputModalities: [model.TextModality.create(), model.ImageModality.create()],
          outputModalities: [model.TextModality.create()] }],
        fetch: async (_input, init) => {
          received.push(String(init?.body));
          return new Response([
            { type: "content_block_start", index: 0, content_block: { type: "text", text: "ok" } },
            { type: "content_block_stop", index: 0 },
            { type: "message_delta", delta: { stop_reason: "end_turn" } },
            { type: "message_stop" },
          ].map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
            headers: { "content-type": "text/event-stream" },
          });
        },
      }));
      const scope = root.createChild();
      scope.setup(() => root.get(providers.ModelProvider).setupModel(brand("image-provider/vision")));
      await scope.ready();
      const service = scope.get(model.ModelService);
      const open = (text: string, imageSize: number) => service.stream({ messages: [
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text }), llm.ImageBlock.create({ mimeType: "image/png", data: "a".repeat(imageSize) })] }),
      ] });
      const success = open("keep", 26 * 1024 ** 2);
      await Array.fromAsync(success);
      expect((await success.result()).error).toBeUndefined();
      expect(received).toHaveLength(1);
      expect(Buffer.byteLength(received[0]!)).toBeLessThanOrEqual(15 * 1024 ** 2);
      expect(received[0]).toContain("Image omitted");
      const rejected = open("x".repeat(26 * 1024 ** 2), 1);
      await Array.fromAsync(rejected);
      expect((await rejected.result()).error).toBeInstanceOf(llm.ImagePayloadErrorInfo);
      expect(received).toHaveLength(1);
    } finally {
      root.dispose();
    }
  } finally {
    await harness.close();
  }
}, 20_000);

it("guards configured OpenAI SDK requests and retains image payload error variants", async () => {
  const harness = await createHarnessModules();
  const received: string[] = [];
  let rejectImage = false;
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = Buffer.concat(chunks).toString();
    received.push(body);
    if (rejectImage && body.includes("data:image/")) {
      response.writeHead(400, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: "invalid image format" } }));
      return;
    }
    response.setHeader("content-type", "text/event-stream");
    response.end('data: {"id":"test","choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  });
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const [di, configured, llm, model, providers, reactivity] = await Promise.all([
      harness.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      harness.load<typeof import("../../packages/pi-ai/src/index.ts")>("/packages/pi-ai/src/index.ts"),
      harness.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
      harness.load<typeof import("../../packages/model/src/index.ts")>("/packages/model/src/index.ts"),
      harness.load<typeof import("../../packages/model-provider/src/index.ts")>("/packages/model-provider/src/index.ts"),
      harness.load<typeof import("reactivity")>("/packages/pi-ai/node_modules/reactivity/dist/index.js"),
    ]);
    const root = di.createRootScope();
    try {
      const runtime = reactivity.shallowRef({ summary: {
        id: brand<import("../../packages/model/src/index.ts").ModelProviderId>("configured"), name: "Fixture", protocol: "openai-completions" as const,
        baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
        revision: "1", hasApiKey: false,
        models: [{ id: "vision", name: "Vision", contextWindow: 128_000, maxTokens: 100, reasoning: false, vision: true }],
      } });
      root.provide(di.createDescriptor(configured.ConfiguredLlmProvider, runtime));
      const scope = root.createChild();
      scope.setup(() => root.get(providers.ModelProvider).setupModel(brand("configured/vision")));
      await scope.ready();
      const service = scope.get(model.ModelService);
      const open = (text: string, imageSize: number) => service.stream({ messages: [
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text }), llm.ImageBlock.create({ mimeType: "image/png", data: "a".repeat(imageSize) })] }),
      ] });
      const success = open("keep", 26 * 1024 ** 2);
      await Array.fromAsync(success);
      expect((await success.result()).error).toBeUndefined();
      expect(received).toHaveLength(1);
      expect(received[0]).toContain("Image omitted");
      expect(Buffer.byteLength(received[0]!)).toBeLessThanOrEqual(15 * 1024 ** 2);
      const rejected = open("x".repeat(26 * 1024 ** 2), 1);
      await Array.fromAsync(rejected);
      expect((await rejected.result()).error).toBeInstanceOf(llm.ImagePayloadErrorInfo);
      expect(received).toHaveLength(1);
      rejectImage = true;
      const recovered = open("keep", 4);
      await Array.fromAsync(recovered);
      expect((await recovered.result()).error).toBeUndefined();
      expect(received).toHaveLength(3);
      expect(received[2]).toContain("Image omitted");
    } finally {
      root.dispose();
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await harness.close();
  }
}, 20_000);
