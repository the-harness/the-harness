import { brand } from "@harness/brand";
import type { ModelId, ModelProviderId } from "@harness/model";
import type { SessionId } from "@harness/session-manager/types";
import { describe, expect, it } from "vite-plus/test";
import * as agentLoop from "../../packages/agent-loop/src/index.ts";
import * as agentLoopSetups from "../../packages/agent-loop/src/setups.ts";
import * as chatControl from "../../packages/chat-control/src/index.ts";
import * as chatControlSetups from "../../packages/chat-control/src/setups.ts";
import * as context from "../../packages/context/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as linkedTree from "../../packages/linked-tree/src/index.ts";
import * as llm from "../../packages/llm/src/index.ts";
import * as mock from "../../packages/mock-llm/src/index.ts";
import * as modelInputModule from "../../packages/model-input/src/index.ts";
import * as providers from "../../packages/model-provider/src/index.ts";
import * as modelSelection from "../../packages/model-selection/src/index.ts";
import * as sessionCommunication from "../../packages/session-communication/src/index.ts";
import * as digest from "../../packages/session-digest/src/index.ts";
import * as sessions from "../../packages/session-manager/src/index.ts";
import * as sessionRuntime from "../../packages/session-runtime/src/index.ts";
import * as sqlite from "../../packages/sqlite/src/index.ts";

async function createTestSession() {
  const root = di.Scope.createRoot();
  root.provideAll([
    di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
    linkedTree.LinkedTree,
    providers.ModelProviderManager,
    sessions.SessionManager,
    digest.SessionDigestStore,
    sessionRuntime.SessionRuntimeManager,
    sessionCommunication.SessionCommunication,
  ]);
  root.setup(() => {
    di.inject(sessionRuntime.SessionRuntimeManager).hooks.setup.use(({ id }, next) => {
      di.useServices([
        di.createDescriptor(digest.SessionDigestService, { id }),
        modelSelection.ModelSelectionService,
        context.Context,
        modelInputModule.ModelInput,
        agentLoop.AgentLoop,
        chatControl.ChatControlService,
      ]);
      agentLoopSetups.useAgentLoop();
      chatControlSetups.useChatControlStreamChunkHook();
      chatControlSetups.useChatControlOutputHook();
      chatControlSetups.useChatControlErrorHook();
      chatControlSetups.useChatControlRunWatch();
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
  const model = providerScope.get(providers.ModelProvider) as mock.ScriptedMockLlmProvider;
  const manager = root.get(sessions.SessionManager);
  const comm = root.get(sessionCommunication.SessionCommunication);
  await root.ready();

  const targetId = brand<SessionId>("target");
  await manager.create({ id: targetId });
  const targetScope = await root.get(sessionRuntime.SessionRuntimeManager).activate(targetId);
  targetScope.get(modelSelection.ModelSelectionService).select(brand<ModelId>("mock-model"));
  const control = targetScope.get(chatControl.ChatControlService);
  await targetScope.ready();

  return {
    root,
    manager,
    model,
    context: targetScope.get(context.Context),
    comm,
    control,
    dispose: () => root.dispose(),
  };
}

describe("SessionCommunication.send", () => {
  it("delivers messages and wakes an idle target session", async () => {
    const env = await createTestSession();
    try {
      env.model.enqueue({ text: "hello back" });
      const idle = env.control.waitForIdle();
      await env.comm.send("target", [
        llm.UserMessage.create({
          content: [llm.TextBlock.create({ text: "ping" })],
        }),
      ]);
      await idle;
      const last = env.context.head;
      expect(last).toBeInstanceOf(llm.AssistantMessage);
      expect(llm.extractText((last as llm.AssistantMessage).content)).toBe("hello back");
    } finally {
      env.dispose();
    }
  });

  it("queues supplementary messages without waking an idle target session", async () => {
    const env = await createTestSession();
    try {
      await env.comm.send("target", [
        llm.UserMessage.create({
          content: [llm.TextBlock.create({ text: "note" })],
          triggersStep: false,
        }),
      ]);
      expect(env.control.isRunning.value).toBe(false);
      expect(env.context.pending).toHaveLength(1);
    } finally {
      env.dispose();
    }
  });

  it("rejects unavailable or draft target sessions", async () => {
    const env = await createTestSession();
    try {
      await env.manager.create({ id: brand<SessionId>("draft-session"), draft: true });
      const msg = llm.UserMessage.create({
        content: [llm.TextBlock.create({ text: "ping" })],
      });
      await expect(env.comm.send("missing", [msg])).rejects.toThrow("is not available");
      await expect(env.comm.send("draft-session", [msg])).rejects.toThrow("is not available");
    } finally {
      env.dispose();
    }
  });
});
