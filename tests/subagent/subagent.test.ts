import { brand } from "@harness/brand";
import type { ModelProviderId } from "@harness/model";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import type { Scope } from "../../packages/di/src/index.ts";
import type { ToolCallId } from "../../packages/llm/src/index.ts";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

type DiModule = typeof import("../../packages/di/src/index.ts");
type LlmModule = typeof import("../../packages/llm/src/index.ts");
type MockLlmModule = typeof import("../../packages/mock-llm/src/index.ts");
type SubagentModule = typeof import("../../packages/subagent/src/index.ts");
type ToolCallModule = typeof import("../../packages/tool-call/src/index.ts");

let harness: HarnessModules;
let modules: Record<string, any>;
let di: DiModule;
let llm: LlmModule;
let subagent: SubagentModule;
let toolCall: ToolCallModule;

beforeAll(async () => {
  harness = await createHarnessModules();
  const entries = await Promise.all(
    Object.entries({
      di: "/packages/di/src/index.ts",
      llm: "/packages/llm/src/index.ts",
      providers: "/packages/model-provider/src/index.ts",
      mock: "/packages/mock-llm/src/index.ts",
      presets: "/packages/agent-preset/src/index.ts",
      sessions: "/packages/session-manager/src/index.ts",
      workspaces: "/packages/workspace-catalog/src/index.ts",
      images: "/packages/image-storage/src/index.ts",
      sqlite: "/packages/sqlite/src/index.ts",
      linkedTree: "/packages/linked-tree/src/index.ts",
      chat: "/packages/chat-control/src/index.ts",
      presetSetups: "/packages/agent-preset/src/setups.ts",
      chatTypes: "/packages/session-digest/src/types.ts",
      context: "/packages/context/src/index.ts",
      contextInjection: "/packages/context-injection/src/index.ts",
      contextSize: "/packages/context-size/src/index.ts",
      cwd: "/packages/cwd/src/index.ts",
      agentLoop: "/packages/agent-loop/src/index.ts",
      agentLoopSetups: "/packages/agent-loop/src/setups.ts",
      agentsMd: "/packages/agents-md/src/index.ts",
      chatControl: "/packages/chat-control/src/index.ts",
      chatControlSetups: "/packages/chat-control/src/setups.ts",
      modelSelection: "/packages/model-selection/src/index.ts",
      piCompaction: "/packages/pi-compaction/src/index.ts",
      skills: "/packages/skills/src/index.ts",
      slashCommands: "/packages/slash-commands/src/index.ts",
      mcp: "/packages/mcp/src/index.ts",
      digest: "/packages/session-digest/src/index.ts",
      status: "/packages/session-status/src/index.ts",
      subagent: "/packages/subagent/src/index.ts",
      subagentSetups: "/packages/subagent/src/setups.ts",
      subagentToolSetups: "/packages/subagent-tool/src/setups.ts",
      toolCall: "/packages/tool-call/src/index.ts",
      toolCallSetups: "/packages/tool-call/src/setups.ts",
    }).map(async ([key, path]) => [key, await harness.load(path)] as const),
  );
  modules = Object.fromEntries(entries);
  ({ di, llm, subagent, toolCall } = modules as never);
});

afterAll(async () => {
  await harness.close();
});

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
          modules.agentLoop.AgentLoop,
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
  const model = providerScope.get(modules.providers.ModelProvider) as InstanceType<MockLlmModule["ScriptedMockLlmProvider"]>;
  const manager = root.get(sessions.SessionManager);
  const digests = root.get(modules.digest.SessionDigestStore);
  await root.ready();
  const digest = digests.get("primary");
  digest.set(
    (await harness.load<typeof import("../../packages/model-selection/src/index.ts")>("/packages/model-selection/src/index.ts")).sessionModelIdField,
    "mock-model",
  );
  digest.set(presets.sessionPresetField, root.get(presets.AgentPresetRegistry).presets.get("probe" as never)!);
  await manager.create({ id: "primary" });
  const primary = manager.sessions.get("primary")?.scope!;
  const { Context } = await harness.load<typeof import("../../packages/context/src/index.ts")>(
    "/packages/context/src/index.ts",
  );
  const context = primary.get(Context);
  await primary.ready();
  return { root, primary, context, mock: model, manager };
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

function requestTexts(mock: InstanceType<MockLlmModule["ScriptedMockLlmProvider"]>, index: number) {
  return mock.requests[index]!.request.messages.map((message) =>
    llm.extractText((message as InstanceType<LlmModule["ContentMessage"]>).content ?? []),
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
      const { Context } = await harness.load<typeof import("../../packages/context/src/index.ts")>(
        "/packages/context/src/index.ts",
      );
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
