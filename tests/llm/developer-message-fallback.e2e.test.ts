import { brand } from "@harness/brand";
import type { ModelProviderId } from "@harness/model";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

let harness: HarnessModules;
let modules: Record<string, any>;

beforeAll(async () => {
  harness = await createHarnessModules();
  const entries = await Promise.all(
    Object.entries({
      di: "/packages/di/src/index.ts",
      llm: "/packages/llm/src/index.ts",
      configuredLlm: "/packages/pi-ai/src/llm.ts",
      deepseek: "/packages/deepseek-llm/src/index.ts",
    }).map(async ([key, path]) => [key, await harness.load(path)] as const),
  );
  modules = Object.fromEntries(entries);
});

afterAll(async () => {
  await harness.close();
});

describe("provider DeveloperMessage fallback", () => {
  it("downgrades mid-conversation DeveloperMessage to <system-reminder> user message when supportsMidConvoSystemMessages is false", () => {
    const { llm, configuredLlm } = modules;

    const request = {
      provider: "anthropic",
      model: "claude-test",
      messages: [
        llm.SystemMessage.create({ content: [llm.TextBlock.create({ text: "Base system prompt" })] }),
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "u1" })] }),
        llm.AssistantMessage.create({
          provider: "anthropic",
          model: "claude-test",
          content: [llm.TextBlock.create({ text: "a1" })],
        }),
        llm.DeveloperMessage.create({
          content: [
            llm.TextBlock.create({ text: "Updated workspace rule" }),
            llm.ImageBlock.create({ mimeType: "image/png", data: "AAAA" }),
          ],
        }),
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "u2" })] }),
      ],
    };

    const anthropicCtx = configuredLlm.toContext(request, {
      id: "claude-test",
      api: "anthropic-messages",
      provider: "anthropic",
    });
    expect(anthropicCtx.messages[0]).toMatchObject({
      role: "system",
      content: "Base system prompt",
    });
    expect(anthropicCtx.messages[3]).toMatchObject({
      role: "user",
      content: [
        { type: "text", text: "<system-reminder>" },
        { type: "text", text: "Updated workspace rule" },
        { type: "image", data: "AAAA", mimeType: "image/png" },
        { type: "text", text: "</system-reminder>" },
      ],
    });

    const nativeCtx = configuredLlm.toContext(request, {
      id: "gpt-test",
      api: "openai-responses",
      provider: "openai",
      compat: { supportsMidConvoSystemMessages: true },
    });
    expect(nativeCtx.messages[3]).toMatchObject({
      role: "system",
      content: "Updated workspace rule",
    });
  });

  it("downgrades DeveloperMessage to <system-reminder> user content on DeepSeek leading-only models and keeps role:system on in-history models", async () => {
    const { di, llm, deepseek } = modules;
    const capturedBodies: any[] = [];

    const mockFetch = async (_url: any, init: any) => {
      capturedBodies.push(JSON.parse(init.body));
      const sse = [
        'event: message_start\ndata: {"type":"message_start","message":{"id":"m1","role":"assistant","content":[],"model":"deepseek-v4-pro","stop_reason":null,"usage":{"input_tokens":1,"output_tokens":1}}}\n\n',
        'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}\n\n',
        'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
        'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":1}}\n\n',
        'event: message_stop\ndata: {"type":"message_stop"}\n\n',
      ].join("");
      return new Response(sse, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    };

    const scope = di.Scope.createRoot();
    scope.provideAll([
      di.createDescriptor(deepseek.DeepSeekLlmProvider, {
        providerId: brand<ModelProviderId>("deepseek"),
        baseUrl: "https://example.invalid",
        apiKey: "test-key",
        fetch: mockFetch,
      }),
    ]);
    const manager = scope.get(modelProvider.ModelProviderManager);
    const modelApi = await modules.load<typeof import("../../packages/model/src/index.ts")>(
      "/packages/model/src/index.ts",
    );

    const messages = [
      llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "u1" })] }),
      llm.DeveloperMessage.create({ content: [llm.TextBlock.create({ text: "Workspace rule" })] }),
    ];

    for await (const _ of manager
      .getModelScope("deepseek/deepseek-v4-pro")!
      .get(modelApi.ModelService)
      .stream({
        messages: [
          llm.SystemMessage.create({ content: [llm.TextBlock.create({ text: "Base system" })] }),
          ...messages,
        ],
      })) {
    }
    expect(capturedBodies[0].system).toBe("Base system");
    expect(capturedBodies[0].messages.some((m: any) => m.role === "system")).toBe(false);
    expect(capturedBodies[0].messages.at(-1)).toMatchObject({
      role: "user",
      content: [
        { type: "text", text: "u1" },
        { type: "text", text: "<system-reminder>" },
        { type: "text", text: "Workspace rule" },
        { type: "text", text: "</system-reminder>" },
      ],
    });

    for await (const _ of manager
      .getModelScope("deepseek/deepseek-flash")!
      .get(modelApi.ModelService)
      .stream({
        messages: [
          llm.SystemMessage.create({ content: [llm.TextBlock.create({ text: "Base system" })] }),
          ...messages,
        ],
      })) {
    }
    expect(capturedBodies[1].messages.at(-1)).toMatchObject({
      role: "system",
      content: [{ type: "text", text: "Workspace rule" }],
    });

    await scope.dispose();
  });
});
