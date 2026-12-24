import { brand } from "@harness/brand";
import type { ModelId, ModelProviderId } from "@harness/model";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vite-plus/test";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type AgentLoopModule = typeof import("../../packages/agent-loop/src/index.ts");
type AgentLoopSetupsModule = typeof import("../../packages/agent-loop/src/setups.ts");
type ChatControlModule = typeof import("../../packages/chat-control/src/index.ts");
type ChatControlSetupsModule = typeof import("../../packages/chat-control/src/setups.ts");
type ChatQueueModule = typeof import("../../packages/chat-queue/src/index.ts");
type ChatQueueSetupsModule = typeof import("../../packages/chat-queue/src/setups.ts");
type ContextModule = typeof import("../../packages/context/src/index.ts");
type DiModule = typeof import("../../packages/di/src/index.ts");
type ImageStorageModule = typeof import("../../packages/image-storage/src/index.ts");
type LinkedTreeModule = typeof import("../../packages/linked-tree/src/index.ts");
type LlmModule = typeof import("../../packages/llm/src/index.ts");
type MockLlmModule = typeof import("../../packages/mock-llm/src/index.ts");
type ModelProviderModule = typeof import("../../packages/model-provider/src/index.ts");
type ModelSelectionModule = typeof import("../../packages/model-selection/src/index.ts");
type ReactivityModule = typeof import("reactivity");
type SqliteModule = typeof import("../../packages/sqlite/src/index.ts");

let harness: HarnessModules;
let agentLoop: AgentLoopModule;
let agentLoopSetups: AgentLoopSetupsModule;
let chatControl: ChatControlModule;
let chatControlSetups: ChatControlSetupsModule;
let chatQueue: ChatQueueModule;
let chatQueueSetups: ChatQueueSetupsModule;
let contextModule: ContextModule;
let di: DiModule;
let imageStorage: ImageStorageModule;
let linkedTree: LinkedTreeModule;
let llm: LlmModule;
let mockLlm: MockLlmModule;
let modelProvider: ModelProviderModule;
let modelSelection: ModelSelectionModule;
let reactivity: ReactivityModule;
let sqlite: SqliteModule;

beforeAll(async () => {
  harness = await createHarnessModules();
  [
    agentLoop,
    agentLoopSetups,
    chatControl,
    chatControlSetups,
    chatQueue,
    chatQueueSetups,
    contextModule,
    di,
    imageStorage,
    linkedTree,
    llm,
    mockLlm,
    modelProvider,
    modelSelection,
    reactivity,
    sqlite,
  ] = await Promise.all([
    harness.load<AgentLoopModule>("/packages/agent-loop/src/index.ts"),
    harness.load<AgentLoopSetupsModule>("/packages/agent-loop/src/setups.ts"),
    harness.load<ChatControlModule>("/packages/chat-control/src/index.ts"),
    harness.load<ChatControlSetupsModule>("/packages/chat-control/src/setups.ts"),
    harness.load<ChatQueueModule>("/packages/chat-queue/src/index.ts"),
    harness.load<ChatQueueSetupsModule>("/packages/chat-queue/src/setups.ts"),
    harness.load<ContextModule>("/packages/context/src/index.ts"),
    harness.load<DiModule>("/packages/di/src/index.ts"),
    harness.load<ImageStorageModule>("/packages/image-storage/src/index.ts"),
    harness.load<LinkedTreeModule>("/packages/linked-tree/src/index.ts"),
    harness.load<LlmModule>("/packages/llm/src/index.ts"),
    harness.load<MockLlmModule>("/packages/mock-llm/src/index.ts"),
    harness.load<ModelProviderModule>("/packages/model-provider/src/index.ts"),
    harness.load<ModelSelectionModule>("/packages/model-selection/src/index.ts"),
    harness.load<ReactivityModule>("/node_modules/reactivity/dist/index.js"),
    harness.load<SqliteModule>("/packages/sqlite/src/index.ts"),
  ]);
});

afterAll(async () => {
  await harness.close();
});

type MockHandler = import("../../packages/mock-llm/src/types.ts").MockHandler;

async function openSession(handler: MockHandler) {
  const root = di.Scope.createRoot();
  root.provideAll([
    di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
    linkedTree.LinkedTree,
    modelProvider.ModelProviderManager,
    di.createDescriptor(
      imageStorage.ImageStorageService,
      join(tmpdir(), `harness-chat-control-${Math.random().toString(36).slice(2)}`),
    ),
  ]);
  const providerScope = root
    .get(modelProvider.ModelProviderManager)
    .createProviderScope(brand<ModelProviderId>("mock"));
  providerScope.provide(
    modelProvider.ModelProvider,
    di.createDescriptor(mockLlm.ScriptedMockLlmProvider, {
      providerId: brand<ModelProviderId>("mock"),
      models: [{ id: "mock-model", name: "Mock" }],
      handler,
    }),
  );
  const session = root.createChild({ id: "session" });
  session.provideAll([
    contextModule.Context,
    modelSelection.ModelSelectionService,
    agentLoop.AgentLoop,
    chatControl.ChatControlService,
    chatQueue.ChatQueueService,
  ]);
  await session.ready();
  session.get(modelSelection.ModelSelectionService).select(brand<ModelId>("mock-model"));
  const context = session.get(contextModule.Context);
  const loop = session.get(agentLoop.AgentLoop);
  const control = session.get(chatControl.ChatControlService);
  const queue = session.get(chatQueue.ChatQueueService);
  const provider = providerScope.get(modelProvider.ModelProvider) as InstanceType<
    MockLlmModule["ScriptedMockLlmProvider"]
  >;
  session.setup(() => {
    agentLoopSetups.useAgentLoop();
    chatControlSetups.useChatControlRunWatch();
    chatControlSetups.useChatControlStreamChunkHook();
    chatControlSetups.useChatControlOutputHook();
    chatControlSetups.useChatControlErrorHook();
    chatQueueSetups.useChatQueueIdleHook();
  });
  return { root, session, context, loop, control, queue, provider };
}

function user(text: string) {
  return llm.UserMessage.create({
    content: [llm.TextBlock.create({ text })],
  });
}

it("keeps activity continuous across drained queue turns and waits for them", async () => {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const opened = await openSession(async (ctx) => {
    if (ctx.callIndex === 0) {
      started.resolve();
      await release.promise;
      return "first";
    }
    return "second";
  });
  try {
    const transitions: boolean[] = [];
    opened.session.run(() => {
      reactivity.watch(
        () => opened.control.active.value,
        (active) => transitions.push(active),
        { flush: "sync" },
      );
    });
    const idle = opened.control.waitForIdle();
    opened.context.pending.push(user("first"));
    await started.promise;
    expect(await opened.queue.push({ target: "queue", messages: [user("second")] })).toBe(true);
    release.resolve();
    await idle;

    expect(opened.provider.requests).toHaveLength(2);
    expect(transitions).toEqual([true, false]);
    expect(opened.control.active.value).toBe(false);
  } finally {
    release.resolve();
    opened.root.dispose();
  }
});

it("aborts between steps before the next run starts", async () => {
  const opened = await openSession(async () => "first");
  try {
    let pushed = false;
    opened.session.setup(() => {
      opened.loop.hooks.handleOutput.use(async (_input, next) => {
        if (!pushed) {
          pushed = true;
          opened.context.pending.push(user("next"));
        }
        await next();
      });
    });
    let wasRunning = false;
    let abortResult: boolean | undefined;
    opened.session.run(() => {
      reactivity.watch(
        () => opened.loop.isRunning.value,
        (running) => {
          if (running) {
            wasRunning = true;
            return;
          }
          if (wasRunning && opened.control.isRunning.value) {
            wasRunning = false;
            abortResult = opened.control.abort();
          }
        },
        { flush: "sync" },
      );
    });
    const idle = opened.control.waitForIdle();
    opened.context.pending.push(user("first"));
    await idle;

    expect(opened.provider.requests).toHaveLength(1);
    expect(abortResult).toBe(true);
    expect(opened.context.state.get(agentLoop.StopField)).toBeInstanceOf(llm.AbortedErrorInfo);
    expect(opened.control.active.value).toBe(false);
  } finally {
    opened.root.dispose();
  }
});

it("preempts a step during retry backoff when steering", async () => {
  const retrySent = Promise.withResolvers<void>();
  const opened = await openSession(async (ctx) => {
    if (ctx.callIndex === 0) {
      ctx.chunk(
        llm.StreamRetryChunk.create({
          attempt: 1,
          maxRetries: 2,
          delayMs: 5_000,
          message: "transient",
        }),
      );
      await ctx.flush();
      retrySent.resolve();
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 150);
        ctx.signal?.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true },
        );
      });
      return "";
    }
    return "done";
  });
  try {
    const first = user("First");
    const steered = user("Steer");
    const idle = opened.control.waitForIdle();
    opened.context.pending.push(first);
    await retrySent.promise;
    await expect.poll(() => opened.control.notice.value).toContain("Retrying");
    opened.context.pending.push(steered);
    opened.control.steer();
    await idle;

    expect(opened.provider.requests).toHaveLength(2);
    expect(
      opened.provider.requests[1]!.request.messages
        .filter((message) => message instanceof llm.UserMessage)
        .map((message) => message.id),
    ).toEqual([first.id, steered.id]);
    expect(
      opened.provider.requests[1]!.request.messages.filter(
        (message) => message instanceof llm.AssistantMessage,
      ),
    ).toHaveLength(0);
    expect(opened.context.state.get(agentLoop.StopField)).toBeUndefined();
  } finally {
    opened.root.dispose();
  }
});

it("preempts a later step during message preparation when steering", async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const opened = await openSession(async (ctx) => (ctx.callIndex === 0 ? "first" : "answered"));
  try {
    let prepareCalls = 0;
    let pushed = false;
    opened.session.setup(() => {
      opened.loop.hooks.prepareMessages.use(async (history, next) => {
        prepareCalls += 1;
        if (prepareCalls === 2) {
          entered.resolve();
          await release.promise;
        }
        return next(history);
      });
      opened.loop.hooks.handleOutput.use(async (_input, next) => {
        if (!pushed) {
          pushed = true;
          opened.context.pending.push(user("followup"));
        }
        await next();
      });
    });
    const idle = opened.control.waitForIdle();
    opened.context.pending.push(user("first"));
    await entered.promise;
    const steered = user("steer");
    opened.context.pending.push(steered);
    opened.control.steer();
    release.resolve();
    await idle;

    expect(prepareCalls).toBe(3);
    expect(opened.provider.requests).toHaveLength(2);
    expect(opened.context.state.get(agentLoop.StopField)).toBeUndefined();
  } finally {
    release.resolve();
    opened.root.dispose();
  }
});
