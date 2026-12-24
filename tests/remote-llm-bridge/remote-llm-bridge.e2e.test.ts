import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { brand } from "@harness/brand";
import { ProviderManagerService } from "../../packages/provider-manager/src/index.ts";
import { usePiAiModelProviderDefinition } from "../../packages/pi-ai/src/setups.ts";
import { createDescriptor, useServices, Scope } from "../../packages/di/src/index.ts";
import { StdioTransportServer } from "../../packages/transport-stdio/src/server.ts";
import {
  AssistantMessage,
  LlmError,
  StreamFinishChunk,
  StreamStartChunk,
  SystemMessage,
  TextBlock,
  TextDeltaChunk,
  TextEndChunk,
  TextStartChunk,
  UserMessage,
  type LlmChunk,
  type LlmStream,
} from "../../packages/llm/src/index.ts";
import { LlmModelInfo, ModelService, TextModality, type ModelId, type ModelProviderId } from "../../packages/model/src/index.ts";
import { DelegatingModelService, ModelProvider, ModelProviderManager, type ModelRequest } from "../../packages/model-provider/src/index.ts";
import { createHostLlmBridgeTransport, RemoteHostLlmBridgeService } from "../../packages/remote-llm-bridge/src/index.ts";
import { RpcClientService, RpcServerService } from "../../packages/rpc/src/index.ts";
import { SqliteService } from "../../packages/sqlite/src/index.ts";
import { StateSyncClientService, StateSyncServerService } from "../../packages/state-sync/src/index.ts";
import { StreamClientService, StreamServerService } from "../../packages/stream/src/index.ts";
import { RootServerTransport, ServerTransport, TransportClient } from "../../packages/transport/src/index.ts";
import { attachHttp2Shims, createStdioDuplex } from "../../packages/transport-stdio/src/duplex.ts";
import { attachHttp2Server } from "../../packages/transport-stdio/src/http2.ts";
import http2 from "node:http2";

class StubHostProvider extends ModelProvider {
  readonly requests: ModelRequest[] = [];
  readonly aborted: boolean[] = [];

  constructor(private readonly providerId: string) {
    super();
  }

  get models(): readonly LlmModelInfo[] {
    return [
      LlmModelInfo.create({
        id: brand<ModelId>(`${this.providerId}/host-model`),
        provider: brand<ModelProviderId>(this.providerId),
        name: "Host Model",
        inputModalities: [TextModality.create()],
        outputModalities: [TextModality.create()],
        contextWindow: 128_000,
        maxTokens: 4096,
      }),
      LlmModelInfo.create({
        id: brand<ModelId>(`${this.providerId}/retryable-err`),
        provider: brand<ModelProviderId>(this.providerId),
        name: "Retryable Error Model",
        inputModalities: [TextModality.create()],
        outputModalities: [TextModality.create()],
        contextWindow: 128_000,
        maxTokens: 4096,
      }),
    ];
  }

  override setupModel(modelId: ModelId): void {
    useServices([
      [
        ModelService,
        createDescriptor(DelegatingModelService, modelId, {
          models: this.models,
          stream: (request) => this.streamRequest(request),
        }),
      ],
    ]);
  }

  private streamRequest(request: ModelRequest): LlmStream {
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
        const [block] = response.message.content;
        yield StreamStartChunk.create();
        yield TextStartChunk.create({ index: 0 });
        yield TextDeltaChunk.create({ index: 0, delta: "hello from host" });
        if (block instanceof TextBlock) yield TextEndChunk.create({ index: 0, block });
        yield StreamFinishChunk.create({ response });
      },
    };
  }
}

class StubRemoteLocalProvider extends ModelProvider {
  get models(): readonly LlmModelInfo[] {
    return [
      LlmModelInfo.create({
        id: brand<ModelId>("local:remote-only/m1"),
        provider: brand<ModelProviderId>("local:remote-only"),
        name: "Remote Local Model",
        inputModalities: [TextModality.create()],
        outputModalities: [TextModality.create()],
        contextWindow: 64_000,
        maxTokens: 2048,
      }),
    ];
  }

  override setupModel(): void {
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
    const hostScope = Scope.createRoot({ id: "host" });
    hostScope.provideAll([
      [SqliteService, createDescriptor(SqliteService, { path: ":memory:" })],
      ModelProviderManager,
      ProviderManagerService,
    ]);
    await hostScope.ready();
    hostScope.setup(() => usePiAiModelProviderDefinition());
    cleanups.push(() => void hostScope.dispose());

    const hostConfigured = hostScope.get(ProviderManagerService);
    const hostManager = hostScope.get(ModelProviderManager);
    const hostLlm = hostScope.get(ModelProviderManager);

    const hostStubScope = hostManager.createProviderScope(brand<ModelProviderId>("deepseek"));
    hostStubScope.provide(ModelProvider, createDescriptor(StubHostProvider, "deepseek"));
    const hostStub = hostStubScope.get(ModelProvider) as StubHostProvider;

    hostConfigured.save({
      id: brand<ModelProviderId>("local:host-openai"),
      type: "openai-completions",
      name: "Host OpenAI",
      config: {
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
      },
    });

    const hostBridgeTransport = hostScope.run(() => createHostLlmBridgeTransport("ssh-test"));

    // Wire host <-> remote over a single HTTP/2 /reverse stream on stdio
    const hostToRemote = new PassThrough();
    const remoteToHost = new PassThrough();

    const remoteScope = Scope.createRoot({ id: "remote" });
    remoteScope.provideAll([
      [SqliteService, createDescriptor(SqliteService, { path: ":memory:" })],
      [ServerTransport, RootServerTransport],
      RpcServerService,
      StreamServerService,
      StateSyncServerService,
      ModelProviderManager,
      ProviderManagerService,
    ]);
    await remoteScope.ready();
    remoteScope.setup(() => usePiAiModelProviderDefinition());
    cleanups.push(() => void remoteScope.dispose());

    const remoteLocalScope = remoteScope
      .get(ModelProviderManager)
      .createProviderScope(brand<ModelProviderId>("local:remote-only"));
    remoteLocalScope.provide(ModelProvider, StubRemoteLocalProvider);

    const stdioServer = new StdioTransportServer({
      serverTransport: remoteScope.get(ServerTransport),
      input: hostToRemote,
      output: remoteToHost,
    });
    cleanups.push(() => stdioServer.dispose());
    const bridge = remoteScope.run(() => new RemoteHostLlmBridgeService(stdioServer.reverseClient));

    const hostDuplex = createStdioDuplex(remoteToHost, hostToRemote);
    const hostClientSession = http2.connect("http://localhost", { createConnection: () => hostDuplex });
    cleanups.push(() => hostClientSession.destroy());

    const reverseReq = hostClientSession.request({ ":method": "POST", ":path": "/reverse" });
    reverseReq.once("error", () => {});
    const stopReverse = attachHttp2Server(hostBridgeTransport, attachHttp2Shims(reverseReq));
    cleanups.push(stopReverse);

    const remoteLlm = remoteScope.get(ModelProviderManager);
    await waitFor(
      () =>
        remoteLlm.models.some((m) => m.provider === "remote-host:local:host-openai") &&
        remoteLlm.models.some((m) => m.provider === "remote-host:deepseek"),
    );

    expect(remoteLlm.models.some((m) => m.provider === "local:remote-only")).toBe(true);
    expect(remoteScope.get(ProviderManagerService).providers.value).toHaveLength(0);

    expect(bridge.providers.value.find((p) => p.id === "remote-host:local:host-openai")?.execution).toBe("remote");

    const stream = remoteLlm.stream({
      model: brand<ModelId>("remote-host:deepseek/host-model"),
      messages: [
        SystemMessage.create({ content: [TextBlock.create({ text: "Be concise." })] }),
        UserMessage.create({ content: [TextBlock.create({ text: "hi" })] }),
      ],
    });
    const chunks: LlmChunk[] = [];
    for await (const chunk of stream) chunks.push(chunk);
    expect(
      chunks.some((c) => c instanceof TextDeltaChunk && c.delta === "hello from host"),
    ).toBe(true);
    expect(hostStub.requests).toHaveLength(1);
    expect(hostStub.requests[0]?.model).toBe("deepseek/host-model");
    expect(hostStub.requests[0]?.messages[0]).toMatchObject({
      content: [{ text: "Be concise." }],
    });

    await bridge.setExecution(brand<ModelProviderId>("remote-host:local:host-openai"), "host");
    expect(bridge.providers.value.find((p) => p.id === "remote-host:local:host-openai")?.execution).toBe("host");

    const errStream = remoteLlm.stream({
      model: brand<ModelId>("remote-host:deepseek/retryable-err"),
      messages: [UserMessage.create({ text: "err" })],
    });
    let caught: unknown;
    try {
      for await (const _ of errStream) {
      }
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(LlmError);
    expect((caught as LlmError).retryable).toBe(true);
  });
});
