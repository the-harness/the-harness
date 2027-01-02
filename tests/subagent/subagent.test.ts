import { brand } from "@harness/brand";
import type { ModelProviderId } from "@harness/model";
import { describe, expect, it } from "vite-plus/test";
import * as agentLoop from "../../packages/agent-loop/src/index.ts";
import * as agentLoopSetups from "../../packages/agent-loop/src/setups.ts";
import * as presets from "../../packages/agent-preset/src/index.ts";
import * as presetSetups from "../../packages/agent-preset/src/setups.ts";
import * as agentsMd from "../../packages/agents-md/src/index.ts";
import * as chatControl from "../../packages/chat-control/src/index.ts";
import * as chatControlSetups from "../../packages/chat-control/src/setups.ts";
import * as context from "../../packages/context/src/index.ts";
import * as contextInjection from "../../packages/context-injection/src/index.ts";
import * as contextSize from "../../packages/context-size/src/index.ts";
import * as cwd from "../../packages/cwd/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import type { Scope } from "../../packages/di/src/index.ts";
import * as images from "../../packages/image-storage/src/index.ts";
import * as linkedTree from "../../packages/linked-tree/src/index.ts";
import * as llm from "../../packages/llm/src/index.ts";
import type { ToolCallId } from "../../packages/llm/src/index.ts";
import * as mcp from "../../packages/mcp/src/index.ts";
import * as mock from "../../packages/mock-llm/src/index.ts";
import * as providers from "../../packages/model-provider/src/index.ts";
import * as modelSelection from "../../packages/model-selection/src/index.ts";
import * as piCompaction from "../../packages/pi-compaction/src/index.ts";
import * as digest from "../../packages/session-digest/src/index.ts";
import * as chatTypes from "../../packages/session-digest/src/types.ts";
import * as sessions from "../../packages/session-manager/src/index.ts";
import * as status from "../../packages/session-status/src/index.ts";
import * as skills from "../../packages/skills/src/index.ts";
import * as slashCommands from "../../packages/slash-commands/src/index.ts";
import * as sqlite from "../../packages/sqlite/src/index.ts";
import * as subagent from "../../packages/subagent/src/index.ts";
import * as subagentSetups from "../../packages/subagent/src/setups.ts";
import * as subagentToolSetups from "../../packages/subagent-tool/src/setups.ts";
import * as toolCall from "../../packages/tool-call/src/index.ts";
import * as toolCallSetups from "../../packages/tool-call/src/setups.ts";
import * as workspaces from "../../packages/workspace-catalog/src/index.ts";
import * as modelInputModule from "../../packages/model-input/src/index.ts";

const modules: Record<string, any> = {
  di,
  llm,
  providers,
  mock,
  presets,
  sessions,
  workspaces,
  images,
  sqlite,
  linkedTree,
  chat: chatControl,
  presetSetups,
  chatTypes,
  context,
  contextInjection,
  contextSize,
  cwd,
  agentLoop,
  agentLoopSetups,
  agentsMd,
  chatControl,
  chatControlSetups,
  modelSelection,
  piCompaction,
  skills,
  slashCommands,
  mcp,
  digest,
  status,
  subagent,
  subagentSetups,
  subagentToolSetups,
  toolCall,
  toolCallSetups,
};

async function createSession() {
  const { providers, mock, presets, sessions, workspaces, images, sqlite, chat } = modules;
  const root = di.Scope.createRoot();
  root.provideAll([
    di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
    modules.providers.ModelProviderManager,
    providers.ModelProviderManager,
    presets.AgentPresetRegistry,
    sessions.SessionManager,
    workspaces.WorkspaceCatalog,
    images.ImageStorageService,
    modules.linkedTree.LinkedTree,
    modules.mcp.McpService,
    modules.digest.SessionDigestStore,
    modules.status.SessionStatusHostService,
  ]);
  root.setup(() => {
    sessions.SessionManager;
    di.inject(sessions.SessionManager).hooks.setup.use(({ id }, next) => {
      di.useServices([
        modules.cwd.CwdService,
        di.createDescriptor(modules.digest.SessionDigestService, { id }),
        modules.modelSelection.ModelSelectionService,
        modules.skills.SkillsService,
        modules.slashCommands.SlashCommandRegistry,
        toolCall.ToolCallService,
      ]);
      next();
    });
    modules.presetSetups.useAgentPresetPrepareHook();
    di.inject(sessions.SessionManager).hooks.setup.use(({ id }, next) => {
      di.useSetup(() => {
        const sessionInfo = di.trackSetupDependency(() => di.inject(sessions.SessionManager).sessions.get(id));
        if (!sessionInfo || sessionInfo.draft) return;
        di.useServices([
          modules.context.Context,
          modules.contextSize.ContextSizeService,
          modules.piCompaction.PiCompactionService,
          modules.agentsMd.AgentsMdService,
          modelInputModule.ModelInput, modules.agentLoop.AgentLoop,
          modules.chatControl.ChatControlService,
          modules.contextInjection.ContextInjectionService,
        ]);
        modules.agentLoopSetups.useAgentLoop();
        modules.chatControlSetups.useChatControlRetryErrorHook();
        modules.chatControlSetups.useChatControlStreamChunkHook();
        modules.chatControlSetups.useChatControlOutputHook();
        modules.chatControlSetups.useChatControlErrorHook();
        modules.chatControlSetups.useChatControlRunWatch();
        modules.presetSetups.useAgentPresetSetup();
      });
      next();
    });
    modules.subagentSetups.useSubagentSetupHook();
    di.inject(presets.AgentPresetRegistry).usePreset({ prepare() {},
      id: "probe",
      name: "Probe",
      setup: () => {
        modules.toolCallSetups.useToolCallDeclarationsHook();
        modules.toolCallSetups.useToolCallBatchDedupHook();
        modules.toolCallSetups.useToolCallExecuteHook();
        modules.subagentToolSetups.useSubagentTool();
      },
    });
  });
  const providerScope = root
    .get(providers.ModelProviderManager)
    .createProviderScope(brand<ModelProviderId>("mock"));
  providerScope.provide(
    modules.providers.ModelProvider,
    di.createDescriptor(mock.ScriptedMockLlmProvider, {
      providerId: brand<ModelProviderId>("mock"),
      models: [{ id: "mock-model", name: "Mock", provider: "mock" }],
    }),
  );
  const model = providerScope.get(modules.providers.ModelProvider) as mock.ScriptedMockLlmProvider;
  const manager = root.get(sessions.SessionManager);
  const digests = root.get(modules.digest.SessionDigestStore);
  await root.ready();
  const digest = digests.get("primary");
  digest.set(modelSelection.sessionModelIdField, "mock-model");
  digest.set(presets.sessionPresetField, root.get(presets.AgentPresetRegistry).presets.get("probe" as never)!);
  await manager.create({ id: "primary" });
  const primary = manager.sessions.get("primary")?.scope!;
  const { Context } = context;
  const ctx = primary.get(Context);
  await primary.ready();
  return { root, primary, context: ctx, mock: model, manager };
}

async function runTool(
  scope: Scope,
  name: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
) {
  const service = scope.get(toolCall.ToolCallService);
  const [result] = await service.execute(
    [
      llm.ToolCallBlock.create({
        id: brand<ToolCallId>(`subagent-call-${Math.random().toString(36).slice(2)}`),
        name,
        arguments: JSON.stringify(args),
      }),
    ],
    signal,
  );
  return { text: llm.extractText(result!.content), isError: result!.isError === true };
}

function requestTexts(mockLlm: mock.ScriptedMockLlmProvider, index: number) {
  return mockLlm.requests[index]!.request.messages.map((message) =>
    llm.extractText((message as llm.ContentMessage).content ?? []),
  );
}

describe("agent manager", () => {
  it("runs setup for each created agent and removes disposed scopes", async () => {
    const session = await createSession();
    try {
      const subagents = session.primary.get(subagent.SubagentService);
      const first = await subagents.create({ name: "one" });
      const second = await subagents.create();
      expect(second.name).toBe("agent-1");
      expect(session.manager.sessions.get(first.id)?.scope).toBeDefined();
      const origin = digestStore?.digests.get(first.id)?.get(modules.sessions.SessionOriginField);
      expect(origin).toBeInstanceOf(subagent.SubagentOrigin);
      expect(session.manager.sessions.get(first.id)?.parentId).toBe("primary");
      await expect(subagents.create({ name: "one" })).rejects.toThrow("agent 'one' already exists");

      session.manager.remove(first.id);
      expect(subagents.get("one")).toBeUndefined();
      expect(session.manager.sessions.get(first.id)?.scope).toBeUndefined();
      expect(subagents.get("agent-1")?.id).toBe(second.id);
      expect((await subagents.create()).name).toBe("agent-2");
    } finally {
      session.root.dispose();
    }
  });

  it("delegates to a fresh child agent and returns its reply", async () => {
    const session = await createSession();
    try {
      session.mock.enqueue({ text: "sub reply" });
      const result = await runTool(session.primary, "subagent", {
        prompt: "summarize the diff",
      });
      expect(result).toEqual({ isError: false, text: "[agent-1]\nsub reply" });
      expect(session.mock.requests).toHaveLength(1);
      expect(requestTexts(session.mock, 0)).toContain("summarize the diff");
    } finally {
      session.root.dispose();
    }
  });

  it("reuses a named agent for follow-up messages and rejects forking into it", async () => {
    const session = await createSession();
    try {
      session.mock.enqueue({ text: "sub reply" });
      session.mock.enqueue({ text: "follow up reply" });
      const first = await runTool(session.primary, "subagent", {
        prompt: "first",
        name: "worker",
      });
      expect(first).toEqual({ isError: false, text: "[worker]\nsub reply" });

      const followUp = await runTool(session.primary, "subagent", {
        prompt: "second",
        name: "worker",
      });
      expect(followUp).toEqual({ isError: false, text: "[worker]\nfollow up reply" });
      expect(session.mock.requests).toHaveLength(2);

      const forked = await runTool(session.primary, "subagent", {
        prompt: "third",
        name: "worker",
        fork: true,
      });
      expect(forked.isError).toBe(true);
      expect(forked.text).toContain("already exists; cannot fork into it");
    } finally {
      session.root.dispose();
    }
  });

  it("forks the caller's context into a new agent", async () => {
    const session = await createSession();
    try {
      session.context.pending.push(
        llm.UserMessage.create({ content: [llm.TextBlock.create({ text: "caller history" })] }),
      );
      session.mock.enqueue({ text: "forked reply" });
      const result = await runTool(session.primary, "subagent", {
        prompt: "continue",
        name: "forked",
        fork: true,
      });
      expect(result).toEqual({ isError: false, text: "[forked]\nforked reply" });
      expect(requestTexts(session.mock, 0)).toEqual(expect.arrayContaining(["caller history", "continue"]));
    } finally {
      session.root.dispose();
    }
  });

  it("rejects a busy named agent without adding the rejected prompt to its context", async () => {
    const session = await createSession();
    const reply = Promise.withResolvers<string>();
    try {
      const worker = await session.primary.get(subagent.SubagentService).create({ name: "worker" });
      session.mock.enqueue(() => reply.promise);

      const first = runTool(session.primary, "subagent", { prompt: "accepted", name: "worker" });
      await session.mock.waitForRequest(1);
      const second = await runTool(session.primary, "subagent", {
        prompt: "rejected",
        name: "worker",
      });
      expect(second).toEqual({ isError: true, text: "agent 'worker' is already running" });
      const { Context } = modules.context;
      const workerContext = session.root.get(sessions.SessionManager).sessions.get(worker.id)?.scope.get(Context)!;
      expect(workerContext.pending.filter((m) => m instanceof llm.UserMessage)).toHaveLength(0);

      reply.resolve("only reply");
      await expect(first).resolves.toEqual({ isError: false, text: "[worker]\nonly reply" });
      expect(session.mock.requests).toHaveLength(1);
    } finally {
      reply.resolve("only reply");
      session.root.dispose();
    }
  });

  it("does not replay a named agent's previous reply after max_tokens", async () => {
    const session = await createSession();
    try {
      session.mock.enqueue({ text: "previous reply" });
      session.mock.enqueue({ text: "incomplete reply", stopReason: "max_tokens" });
      const first = await runTool(session.primary, "subagent", { name: "worker", prompt: "first" });
      expect(first).toEqual({ isError: false, text: "[worker]\nprevious reply" });

      const second = await runTool(session.primary, "subagent", {
        name: "worker",
        prompt: "second",
      });
      expect(second).toEqual({ isError: true, text: "Model stopped after reaching max_tokens." });
      expect(session.mock.requests).toHaveLength(2);
    } finally {
      session.root.dispose();
    }
  });
});
