import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { ConfiguredModelProviders } from "../../packages/configured-model-providers/src/index.ts";
import { createDescriptor, createRootScope, type Scope } from "../../packages/di/src/index.ts";
import { serveStdioRuntime } from "../../packages/harness-stdio/src/index.ts";
import { AssistantMessage, LlmError, LlmProvider, LlmService, TextBlock, TextModality, UserMessage, type LlmChunk, type LlmModelInfo, type LlmRequest, type LlmStream } from "../../packages/llm/src/index.ts";
import { ModelProviderManager } from "../../packages/model-provider/src/index.ts";
import { createHostLlmBridgeTransport, RemoteHostLlmBridgeService } from "../../packages/remote-llm-bridge/src/index.ts";
import { RpcClientService, RpcServerService } from "../../packages/rpc/src/index.ts";
import { SqliteService } from "../../packages/sqlite/src/index.ts";
import { StateSyncClientService, StateSyncServerService } from "../../packages/state-sync/src/index.ts";
import { StreamClientService, StreamServerService } from "../../packages/stream/src/index.ts";
import { RootServerTransport, ServerTransport, Transport } from "../../packages/transport/src/index.ts";
import { attachHttp2Shims, createStdioDuplex } from "../../packages/harness-stdio/src/duplex.ts";
import { attachHttp2Server } from "../../packages/harness-stdio/src/http2.ts";
import http2 from "node:http2";

class StubHostProvider extends LlmProvider {
  readonly requests: LlmRequest[] = [];
  readonly aborted: boolean[] = [];

  constructor(private readonly providerId: string) {
    super();
  }

  get models(): readonly LlmModelInfo[] {
    return [
      {
        id: `${this.providerId}/host-model`,
        provider: this.providerId,
        name: "Host Model",
        reasoning: false,
        inputModalities: [TextModality.create()],
        outputModalities: [TextModality.create()],
        contextWindow: 128_000,
        maxTokens: 4096,
      },
    ];
  }

  stream(request: LlmRequest): LlmStream {
    this.requests.push(request);
    if (request.model.includes("retryable-err")) {
      return {
        result: () => Promise.reject(new LlmError("Rate limited", { retryable: true })),
        async *[Symbol.asyncIterator](): AsyncGenerator<LlmChunk> {
          throw new LlmError("Rate limited", { retryable: true });
        },
      };
    }
    const abortedList = this.aborted;
    const response = {
      message: AssistantMessage.create({
        provider: request.provider,
        model: request.model,
        content: [TextBlock.create({ text: "hello from host" })],
      }),
      stopReason: "stop" as const,
    };
    return {
      result: () => Promise.resolve(response),
      async *[Symbol.asyncIterator](): AsyncGenerator<LlmChunk> {
        if (request.signal) {
          request.signal.addEventListener("abort", () => abortedList.push(true), { once: true });
        }
        yield { type: "text_delta", delta: "hello from host" };
        yield { type: "finish", response };
      },
    };
  }
}

class StubRemoteLocalProvider extends LlmProvider {
  get models(): readonly LlmModelInfo[] {
    return [
      {
        id: "local:remote-only/m1",
        provider: "local:remote-only",
        name: "Remote Local Model",
        reasoning: false,
        inputModalities: [TextModality.create()],
        outputModalities: [TextModality.create()],
        contextWindow: 64_000,
        maxTokens: 2048,
      },
    ];
  }

  stream(): LlmStream {
    throw new Error("unused");
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for condition");
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe("remote-llm-bridge end-to-end over multiplexed stdio", () => {
  const cleanups: Array<() => void> = [];

  afterEach(() => {
    for (const fn of cleanups.splice(0).reverse()) fn();
  });

  it("pulls host providers in-memory and proxies streams without double systemPrompt projection", async () => {
    const hostScope = createRootScope({ id: "host" });
    hostScope.provideAll([
      [SqliteService, createDescriptor(SqliteService, { path: ":memory:" })],
      ModelProviderManager,
      ConfiguredModelProviders,
      LlmService,
    ]);
    cleanups.push(() => void hostScope.dispose());

    const hostConfigured = hostScope.get(ConfiguredModelProviders);
    const hostManager = hostScope.get(ModelProviderManager);
    const hostLlm = hostScope.get(LlmService);

    const hostStubScope = hostManager.create({ id: "deepseek" });
    hostStubScope.provide(LlmProvider, createDescriptor(StubHostProvider, "deepseek"));
    const hostStub = hostStubScope.get(LlmProvider) as StubHostProvider;

    hostConfigured.save({
      id: "local:host-openai",
      name: "Host OpenAI",
      protocol: "openai-completions",
      baseUrl: "https://api.example.com/v1",
      autoDiscover: false,
      apiKey: "sk-secret",
      models: [
        {
          id: "gpt-4o",
          name: "GPT-4o",
          contextWindow: 128_000,
          maxTokens: 4096,
          reasoning: false,
          vision: false,
        },
      ],
    });

    const hostBridgeTransport = hostScope.run(() => createHostLlmBridgeTransport("ssh-test"));

    // Wire host <-> remote over a single HTTP/2 /reverse stream on stdio
    const hostToRemote = new PassThrough();
    const remoteToHost = new PassThrough();

    const remoteScope = createRootScope({ id: "remote" });
    remoteScope.provideAll([
      [SqliteService, createDescriptor(SqliteService, { path: ":memory:" })],
      [ServerTransport, RootServerTransport],
      RpcServerService,
      StreamServerService,
      StateSyncServerService,
      ModelProviderManager,
      ConfiguredModelProviders,
      LlmService,
    ]);
    cleanups.push(() => void remoteScope.dispose());

    const remoteLocalScope = remoteScope.get(ModelProviderManager).create({ id: "local:remote-only" });
    remoteLocalScope.provide(LlmProvider, StubRemoteLocalProvider);

    let bridge!: RemoteHostLlmBridgeService;
    const stopRuntime = serveStdioRuntime(
      remoteScope.get(ServerTransport) as RootServerTransport,
      hostToRemote,
      remoteToHost,
      {
        onReverseTransport: (reverseTransport) => {
          bridge = remoteScope.run(() => new RemoteHostLlmBridgeService(reverseTransport));
        },
      },
    );
    cleanups.push(stopRuntime);

    const hostDuplex = createStdioDuplex(remoteToHost, hostToRemote);
    const hostClientSession = http2.connect("http://localhost", { createConnection: () => hostDuplex });
    cleanups.push(() => hostClientSession.destroy());

    const reverseReq = hostClientSession.request({ ":method": "POST", ":path": "/reverse" });
    reverseReq.once("error", () => {});
    const stopReverse = attachHttp2Server(hostBridgeTransport, attachHttp2Shims(reverseReq));
    cleanups.push(stopReverse);

    const remoteLlm = remoteScope.get(LlmService);
    await waitFor(
      () =>
        remoteLlm.models.some((m) => m.provider === "remote-host:local:host-openai") &&
        remoteLlm.models.some((m) => m.provider === "remote-host:deepseek"),
    );

    // 1. Remote local model and remote-host:* models are both exposed
    expect(remoteLlm.models.some((m) => m.provider === "local:remote-only")).toBe(true);
    // 2. Remote SQLite does not persist remote-host:* providers
    expect(remoteScope.get(ConfiguredModelProviders).providers.value).toHaveLength(0);

    // 3. Default execution for configured provider is "remote"
    expect(bridge.providers.value.find((p) => p.id === "remote-host:local:host-openai")?.execution).toBe("remote");

    // 4. Built-in host provider ("deepseek") proxies to host with exact provider routing & no duplicate systemPrompt
    const stream = remoteLlm.stream({
      provider: "remote-host:deepseek",
      model: "remote-host:deepseek/host-model",
      systemPrompt: "Be concise.",
      messages: [UserMessage.create({ text: "hi" })],
    });
    const chunks: LlmChunk[] = [];
    for await (const chunk of stream) chunks.push(chunk);
    expect(chunks.some((c) => c.type === "text_delta" && c.delta === "hello from host")).toBe(true);
    expect(hostStub.requests).toHaveLength(1);
    expect(hostStub.requests[0]?.provider).toBe("deepseek");
    expect(hostStub.requests[0]?.systemPrompt).toBe("Be concise.");

    // 5. Switch configured provider to "host" proxy and verify LlmError.retryable is preserved
    await bridge.setExecution("remote-host:local:host-openai", "host");
    expect(bridge.providers.value.find((p) => p.id === "remote-host:local:host-openai")?.execution).toBe("host");

    const errStream = remoteLlm.stream({
      provider: "remote-host:deepseek",
      model: "remote-host:deepseek/retryable-err",
      messages: [UserMessage.create({ text: "err" })],
    });
    let caught: unknown;
    try {
      for await (const _ of errStream) {
        // consume
      }
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(LlmError);
    expect((caught as LlmError).retryable).toBe(true);
  });
});
