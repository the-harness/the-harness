import { brand } from "@harness/brand";
import type { ModelId, ModelProviderId } from "@harness/model";
import type { SessionId } from "@harness/session-manager/types";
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
      providers: "/packages/model-provider/src/index.ts",
      mock: "/packages/mock-llm/src/index.ts",
      sessions: "/packages/session-manager/src/index.ts",
      sqlite: "/packages/sqlite/src/index.ts",
      linkedTree: "/packages/linked-tree/src/index.ts",
      context: "/packages/context/src/index.ts",
      agentLoop: "/packages/agent-loop/src/index.ts",
      agentLoopSetups: "/packages/agent-loop/src/setups.ts",
      chatControl: "/packages/chat-control/src/index.ts",
      chatControlSetups: "/packages/chat-control/src/setups.ts",
      modelSelection: "/packages/model-selection/src/index.ts",
      digest: "/packages/session-digest/src/index.ts",
      sessionCommunication: "/packages/session-communication/src/index.ts",
    }).map(async ([key, path]) => [key, await harness.load(path)] as const),
  );
  modules = Object.fromEntries(entries);
});

afterAll(async () => {
  await harness.close();
});

async function createTestSession() {
  const {
    di,
    llm,
    providers,
    mock,
    sessions,
    sqlite,
    linkedTree,
    context,
    agentLoop,
    agentLoopSetups,
    chatControl,
    chatControlSetups,
    modelSelection,
    digest,
    sessionCommunication,
  } = modules;

  const root = di.Scope.createRoot();
  root.provideAll([
    di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
    linkedTree.LinkedTree,
    providers.ModelProviderManager,
    sessions.SessionManager,
    digest.SessionDigestStore,
    sessionCommunication.SessionCommunication,
  ]);
  root.setup(() => {
    di.inject(sessions.SessionManager).hooks.setup.use(({ id }, next) => {
      di.useServices([
        di.createDescriptor(digest.SessionDigestService, { id }),
        modelSelection.ModelSelectionService,
      ]);
      di.useSetup(() => {
        const info = di.trackSetupDependency(() => di.inject(sessions.SessionManager).sessions.get(id));
        if (!info || info.draft) return;
        di.useServices([context.Context, agentLoop.AgentLoop, chatControl.ChatControlService]);
        agentLoopSetups.useAgentLoop();
        chatControlSetups.useChatControlStreamChunkHook();
        chatControlSetups.useChatControlOutputHook();
        chatControlSetups.useChatControlErrorHook();
        chatControlSetups.useChatControlRunWatch();
        sessionCommunication.useSessionCommunication();
      });
      next();
    });
  });

  const providerScope = root
    .get(providers.ModelProviderManager)
    .createProviderScope(brand<ModelProviderId>("mock"));
  providerScope.provide(
    providers.ModelProvider,
    di.createDescriptor(mock.ScriptedMockLlmProvider, {
      providerId: brand<ModelProviderId>("mock"),
      models: [{ id: "mock-model", name: "Mock", provider: "mock" }],
    }),
  );
  const model = providerScope.get(providers.ModelProvider);
  const manager = root.get(sessions.SessionManager);
  const digests = root.get(digest.SessionDigestStore);
  const comm = root.get(sessionCommunication.SessionCommunication);
  await root.ready();

  const targetId = brand<SessionId>("target");
  await manager.create({ id: targetId });
  const targetScope = manager.sessions.get(targetId)!.scope;
  targetScope.get(modelSelection.ModelSelectionService).select(brand<ModelId>("mock-model"));
  const control = targetScope.get(chatControl.ChatControlService);
  await targetScope.ready();

  return {
    root,
    llm,
    model,
    comm,
    control,
    dispose: () => root.dispose(),
  };
}

describe("SessionCommunication idle hook settlement", () => {
  it("resolves answer with assistant content when the target session completes", async () => {
    const env = await createTestSession();
    try {
      env.model.enqueue({ text: "hello back" });
      const sent = await env.comm.send("target", [
        env.llm.UserMessage.create({
          content: [env.llm.TextBlock.create({ text: "ping" })],
        }),
      ]);
      const content = await sent.answer;
      expect(env.llm.extractText(content)).toBe("hello back");
    } finally {
      env.dispose();
    }
  });

  it("rejects answer with the stop error when the target session fails", async () => {
    const env = await createTestSession();
    try {
      env.model.enqueue({
        error: env.llm.LlmErrorInfo.create({ message: "provider boom" }),
      });
      const sent = await env.comm.send("target", [
        env.llm.UserMessage.create({
          content: [env.llm.TextBlock.create({ text: "ping" })],
        }),
      ]);
      await expect(sent.answer).rejects.toThrow("provider boom");
    } finally {
      env.dispose();
    }
  });

  it("rejects answer as aborted when the target session run is aborted", async () => {
    const env = await createTestSession();
    try {
      let started!: () => void;
      const onStart = new Promise<void>((resolve) => {
        started = resolve;
      });
      env.model.enqueue(async ({ signal }) => {
        started();
        await new Promise<void>((resolve) => {
          signal.addEventListener("abort", () => resolve(), { once: true });
        });
      });
      const sent = await env.comm.send("target", [
        env.llm.UserMessage.create({
          content: [env.llm.TextBlock.create({ text: "ping" })],
        }),
      ]);
      await onStart;
      env.control.abort();
      await expect(sent.answer).rejects.toThrow("Session run aborted");
    } finally {
      env.dispose();
    }
  });
});
