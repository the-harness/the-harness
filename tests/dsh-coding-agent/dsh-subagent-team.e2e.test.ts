import { brand } from "@harness/brand";
import type { ModelProviderId } from "@harness/model";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import * as agentLoop from "../../packages/agent-loop/src/index.ts";
import * as agentLoopSetups from "../../packages/agent-loop/src/setups.ts";
import * as presets from "../../packages/agent-preset/src/index.ts";
import * as presetSetups from "../../packages/agent-preset/src/setups.ts";
import * as agentsMd from "../../packages/agents-md/src/index.ts";
import * as chatControl from "../../packages/chat-control/src/index.ts";
import * as chatControlSetups from "../../packages/chat-control/src/setups.ts";
import * as chatTranscript from "../../packages/chat-transcript/src/index.ts";
import * as chatTranscriptSetups from "../../packages/chat-transcript/src/setups.ts";
import * as context from "../../packages/context/src/index.ts";
import * as contextInjection from "../../packages/context-injection/src/index.ts";
import * as contextInjectionSetups from "../../packages/context-injection/src/setups.ts";
import * as contextSize from "../../packages/context-size/src/index.ts";
import * as cwd from "../../packages/cwd/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as dsh from "../../packages/dsh-coding-agent/src/index.ts";
import * as dshSubagent from "../../packages/dsh-subagent/src/index.ts";
import * as dshTeam from "../../packages/dsh-team/src/index.ts";
import * as fs from "../../packages/fs/src/index.ts";
import * as images from "../../packages/image-storage/src/index.ts";
import * as linkedTree from "../../packages/linked-tree/src/index.ts";
import * as llm from "../../packages/llm/src/index.ts";
import type { ToolCallId } from "../../packages/llm/src/index.ts";
import * as llmRetrySetups from "../../packages/llm-retry/src/setups.ts";
import * as mcp from "../../packages/mcp/src/index.ts";
import * as mock from "../../packages/mock-llm/src/index.ts";
import * as providers from "../../packages/model-provider/src/index.ts";
import * as modelSelection from "../../packages/model-selection/src/index.ts";
import * as piCompaction from "../../packages/pi-compaction/src/index.ts";
import * as digest from "../../packages/session-digest/src/index.ts";
import * as chatTypes from "../../packages/session-digest/src/types.ts";
import * as instructions from "../../packages/session-instructions/src/index.ts";
import * as instructionsSetups from "../../packages/session-instructions/src/setups.ts";
import * as sessions from "../../packages/session-manager/src/index.ts";
import * as status from "../../packages/session-status/src/index.ts";
import * as statusSetups from "../../packages/session-status/src/setups.ts";
import * as skills from "../../packages/skills/src/index.ts";
import * as slash from "../../packages/slash-commands/src/index.ts";
import * as sqlite from "../../packages/sqlite/src/index.ts";
import * as subagent from "../../packages/subagent/src/index.ts";
import * as subagentSetups from "../../packages/subagent/src/setups.ts";
import * as toolCall from "../../packages/tool-call/src/index.ts";
import * as interaction from "../../packages/user-interaction/src/index.ts";
import * as webSearch from "../../packages/web-search/src/index.ts";
import * as workspaces from "../../packages/workspace-catalog/src/index.ts";
import * as modelInputModule from "../../packages/model-input/src/index.ts";

const m: Record<string, any> = {
  di,
  fs,
  llm,
  webSearch,
  providers,
  mock,
  presets,
  sessions,
  workspaces,
  images,
  sqlite,
  linkedTree,
  agentLoop,
  agentLoopSetups,
  agentsMd,
  chat: chatControl,
  presetSetups,
  instructionsSetups,
  instructions,
  chatTypes,
  chatControl,
  chatControlSetups,
  chatTranscript,
  chatTranscriptSetups,
  context,
  contextInjection,
  contextInjectionSetups,
  contextSize,
  cwd,
  llmRetrySetups,
  mcp,
  modelSelection,
  piCompaction,
  digest,
  skills,
  status,
  statusSetups,
  subagent,
  subagentSetups,
  toolCall,
  interaction,
  slash,
  dsh,
  dshTeam,
  dshSubagent,
};

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "harness-dsh-team-e2e-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

async function createDshSession(workspaceDir: string) {
  const { di, fs, llm, providers, mock, presets, sessions, workspaces, images, sqlite, chat, subagent, interaction, dsh } = m;
  const root = di.Scope.createRoot();
  root.provideAll([
    di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
    m.providers.ModelProviderManager,
    m.webSearch.WebSearchService,
    providers.ModelProviderManager,
    presets.AgentPresetRegistry,
    sessions.SessionManager,
    workspaces.WorkspaceCatalog,
    m.instructions.SessionInstructionsService,
    images.ImageStorageService,
    m.linkedTree.LinkedTree,
    m.mcp.McpService,
    m.digest.SessionDigestStore,
    m.status.SessionStatusHostService,
    interaction.InteractionHostService,
  ]);
  const ws = {
    id: "ws-team",
    name: "dsh-team-test",
    executors: [{ folders: [fs.OsFsPath.create({ harnessId: "local", path: workspaceDir })] }],
  };
  root.get(workspaces.WorkspaceCatalog).host.items.push(ws);
  root.setup(() => {
    const digestStore = di.optionalInject(m.digest.SessionDigestStore);
    const wsCatalog = di.inject(workspaces.WorkspaceCatalog);
    root.get(sessions.SessionManager).hooks.setup.use(({ id }: { id: string }, next: () => void) => {
      const cwd = wsCatalog
        .resolve(digestStore?.digests.get(id)?.get(m.chatTypes.sessionWorkspaceIdField))
        ?.executors[0]?.folders[0]?.path.trim();
      di.useServices([
        di.createDescriptor(m.cwd.CwdService, cwd || undefined),
        di.createDescriptor(m.digest.SessionDigestService, { id }),
        m.modelSelection.ModelSelectionService,
        m.skills.SkillsService,
        m.slash.SlashCommandRegistry,
        m.toolCall.ToolCallService,
        m.status.SessionStatusService,
        interaction.SessionInteractionService,
      ]);
      next();
    });
    m.presetSetups.useAgentPresetPrepareHook();
    root.get(sessions.SessionManager).hooks.setup.use(({ id }: { id: string }, next: () => void) => {
      di.useSetup(() => {
        const sessionInfo = di.trackSetupDependency(() => di.inject(sessions.SessionManager).sessions.get(id));
        if (!sessionInfo || sessionInfo.draft) return;
        di.useServices([
          m.context.Context,
          m.contextSize.ContextSizeService,
          m.piCompaction.PiCompactionService,
          m.agentsMd.AgentsMdService,
          modelInputModule.ModelInput, m.agentLoop.AgentLoop,
          m.chatControl.ChatControlService,
          m.chatTranscript.ChatTranscriptService,
          m.contextInjection.ContextInjectionService,
        ]);
        m.agentLoopSetups.useAgentLoop();
        m.llmRetrySetups.useAgentLoopRetryOutputHook();
        m.chatControlSetups.useChatControlRetryErrorHook();
        m.chatControlSetups.useChatControlStreamChunkHook();
        m.chatControlSetups.useChatControlOutputHook();
        m.chatControlSetups.useChatControlErrorHook();
        m.chatControlSetups.useChatControlRunWatch();
        m.chatTranscriptSetups.useChatTranscriptStreamChunkHook();
        m.chatTranscriptSetups.useChatTranscriptOutputHook();
        m.statusSetups.useSessionStatusHook();
        m.contextInjectionSetups.useContextInjectionSeedHook();
        m.contextInjectionSetups.useContextInjectionUpdateHook();
        m.instructionsSetups.useSessionInstructionsSource();
        m.presetSetups.useAgentPresetSetup();
      });
      next();
    });
    m.subagentSetups.useSubagentSetupHook();
    m.di.inject(m.presets.AgentPresetRegistry).usePreset(m.dsh.DshCodingAgentPreset.create());
  });

  const providerScope = root
    .get(providers.ModelProviderManager)
    .createProviderScope(brand<ModelProviderId>("mock"));
  providerScope.provide(
    m.providers.ModelProvider,
    di.createDescriptor(mock.ScriptedMockLlmProvider, {
      providerId: brand<ModelProviderId>("mock"),
      models: [{ id: "mock-model", name: "Mock", provider: "mock", contextWindow: 128000, maxTokens: 4096 }],
    }),
  );
  const mockLlm = providerScope.get(m.providers.ModelProvider);
  await root.ready();
  const createdId = await root.get(sessions.SessionManager).create({
    id: "main",
    workspaceId: ws.id,
    modelId: "mock:mock-model",
    presetId: "dsh",
  });
  const scope = root.get(sessions.SessionManager).sessions.get(createdId)?.scope;
  await scope.ready();
  const chatSession = scope.get(chat.ChatControlService);
  return { root, scope, chatSession, mockLlm };
}

async function runUserTurn(targetScope: any, text: string) {
  const { llm, chatControl, context } = m;
  const ended = targetScope.get(chatControl.ChatControlService).waitForIdle();
  targetScope.get(context.Context).pending.push(
    llm.UserMessage.create({ content: [llm.TextBlock.create({ text })] }),
  );
  await ended;
}

async function executeTool(scope: any, name: string, args: Record<string, unknown>) {
  const [result] = await scope.get(m.toolCall.ToolCallService).execute([
    m.llm.ToolCallBlock.create({ id: brand<ToolCallId>(crypto.randomUUID()), name, arguments: JSON.stringify(args) }),
  ]);
  expect(result.isError).toBe(false);
  return m.llm.extractText(result.content);
}

async function finishRun(targetScope: any) {
  const control = targetScope.get(m.chatControl.ChatControlService);
  // A turn that already finished before this call has nothing left to wait for.
  if (!control.isRunning.value && !targetScope.get(m.agentLoop.AgentLoop).shouldSend()) return;
  await control.waitForIdle();
  expect(control.notice.value).not.toMatch(/^Request failed/);
}

describe("dsh subagent and agent team e2e", () => {
  it("spawns subagent, delivers settlement notice, and supports list_agents / send_message", async () => {
    const { root, scope, chatSession, mockLlm } = await createDshSession(makeTempDir());
    try {
      mockLlm.enqueue("worker finished inspection", "parent received result");
      await executeTool(scope, "subagent", {
        description: "Inspect repository", name: "worker", prompt: "Check files and report",
      });
      const worker = scope.get(m.subagent.SubagentService).get("worker");
      const workerScope = root.get(m.sessions.SessionManager).sessions.get(worker.id)?.scope;
      await finishRun(workerScope);

      const childUserTexts = mockLlm.requests[0].request.messages
        .filter((msg: any) => msg instanceof m.llm.UserMessage)
        .map((msg: any) => m.llm.extractText(msg.content)).join("\n");
      expect(childUserTexts).toContain('Your name is "worker".');
      expect(childUserTexts).toContain("You are a delegated subagent:");
      expect(childUserTexts).toContain("Your final answer is delivered automatically");
      await finishRun(scope);
      const parentInputs = (request: number) => mockLlm.requests[request].request.messages
        .filter((msg: any) => msg instanceof m.llm.UserMessage)
        .map((msg: any) => m.llm.extractText(msg.content)).join("\n");
      expect(parentInputs(1)).toContain("Background subagent worker finished");
      expect(parentInputs(1)).toContain("worker finished inspection");

      mockLlm.enqueue("worker received follow-up", "parent received follow-up result");
      await executeTool(scope, "send_message", { agent: "worker", message: "Check again" });
      await finishRun(workerScope);
      await finishRun(scope);
      expect(parentInputs(3)).toContain("worker received follow-up");

      const restored = await createDshSession(makeTempDir());
      try {
        const summary = root.get(m.sessions.SessionManager).sessions.get(worker.id)!;
        await restored.root.get(m.sessions.SessionManager).create({ id: "restored-worker", parentId: summary.parentId });
        expect(await executeTool(restored.scope, "list_agents", {})).toContain("worker [inactive] — Inspect repository");
      } finally {
        restored.root.dispose();
      }
    } finally {
      root.dispose();
    }
  });

  it("includes a child's closing reply when more tools ran after messaging its parent", async () => {
    const { root, scope, chatSession, mockLlm } = await createDshSession(makeTempDir());
    const gate = new m.mock.MockGate();
    try {
      const agents = scope.get(m.subagent.SubagentService);
      const worker = await agents.create({ name: "worker" });
      mockLlm.enqueue(async (ctx: any) => {
        await gate.wait(ctx.signal);
        return "parent done";
      });
      void (async () => {
        for await (const _ of chatSession.stream({
          message: m.llm.UserMessage.create({ content: [m.llm.TextBlock.create({ text: "Wait" })] }),
        })) {
          // drain stream
        }
      })();
      await gate.arrived;

      const update = { toolCalls: [{ name: "send_message", arguments: { agent: "lead", message: "Progress" } }] };
      mockLlm.enqueue(update, "duplicate closing reply");
      await agents.send(worker, "Send the update");
      mockLlm.enqueue(update, { toolCalls: [{ name: "list_agents", arguments: {} }] }, "new finding");
      await agents.send(worker, "Send the update and inspect the roster");

      const { Context } = m.context;
      const workerContext = scope.get(m.sessions.SessionManager).sessions.get(worker.id)?.scope.get(Context);
      mockLlm.enqueue(update, () => {
        workerContext.pending.push(m.llm.UserMessage.create({
          content: [m.llm.TextBlock.create({ text: "One more question" })],
        }));
        return "interim reply";
      }, "answer to the new question");
      await agents.send(worker, "Send an update");

      const notices = scope.get(Context).pending.filter((msg: any) => msg instanceof m.llm.UserMessage)
        .map((msg: any) => m.llm.extractText(msg.content));
      expect(notices.some((s: string) => s.includes("its closing message is omitted"))).toBe(true);
      expect(notices.some((s: string) => s.includes("Its closing message:\n\nnew finding"))).toBe(true);
      expect(notices.some((s: string) => s.includes("Its closing message:\n\nanswer to the new question"))).toBe(true);
      expect(notices.join("\n")).not.toContain("duplicate closing reply");
    } finally {
      scope.get(m.chatControl.ChatControlService).abort();
      gate.release();
      await finishRun(scope);
      root.dispose();
    }
  });

  it("waits for queued and newly started children and releases waiters with their session", async () => {
    const { root, scope, chatSession, mockLlm } = await createDshSession(makeTempDir());
    const agents = scope.get(m.subagent.SubagentService);
    const manager = root.get(m.sessions.SessionManager);
    const tree = scope.get(m.dshSubagent.DshSubagentService);
    const gatedReply = () => {
      const gate = new m.mock.MockGate();
      mockLlm.enqueue(async ({ signal }: { signal: AbortSignal }) => {
        await gate.wait(signal);
        return "done";
      });
      return gate;
    };
    const parentGate = gatedReply();
    const parentRun = runUserTurn(scope, "Wait for the workers");
    try {
      await parentGate.arrived;
      await tree.waitForTreeWork();
      const worker = await agents.create({ name: "worker" });
      const workerScope = manager.sessions.get(worker.id)?.scope;
      const workerChatControl = workerScope.get(m.chatControl.ChatControlService);
      const firstGate = gatedReply();
      const firstRun = runUserTurn(workerScope, "First");
      await firstGate.arrived;
      let treeIdle = false;
      void tree.waitForTreeWork().then(() => { treeIdle = true; });

      const workerTree = manager.sessions.get(worker.id)?.scope.get(m.dshSubagent.DshSubagentService);
      let workerWaitEnded = false;
      void workerTree.waitForTreeWork().then(() => { workerWaitEnded = true; });
      const nextGate = gatedReply();
      let pushedNext = false;
      void workerChatControl.waitForIdle().then(() => {
        if (pushedNext) return;
        pushedNext = true;
        manager.sessions.get(worker.id)?.scope.get(Context).pending.push(m.llm.UserMessage.create({
          content: [m.llm.TextBlock.create({ text: "Next" })],
        }));
      });
      firstGate.release();
      await firstRun;
      await nextGate.arrived;
      expect(treeIdle).toBe(false);

      const late = await agents.create({ name: "late" });
      const lateScope = manager.sessions.get(late.id)?.scope;
      const lateGate = gatedReply();
      const lateRun = runUserTurn(lateScope, "Work in parallel");
      await lateGate.arrived;
      nextGate.release();
      await finishRun(workerScope);
      expect(treeIdle).toBe(false);
      expect(workerWaitEnded).toBe(false);

      root.get(m.sessions.SessionManager).remove(worker.id);
      await Promise.resolve();
      expect(workerWaitEnded).toBe(true);
      expect(treeIdle).toBe(false);
      root.get(m.sessions.SessionManager).remove(late.id);
      await lateRun;
      expect(treeIdle).toBe(true);
    } finally {
      scope.get(m.chatControl.ChatControlService).abort();
      parentGate.release();
      await parentRun;
      root.dispose();
    }
  });

  it("enables agent team via /team, manages CAS shared tasks, and retires on /team off", async () => {
    const dir = makeTempDir();
    const { root, scope, chatSession, mockLlm } = await createDshSession(dir);
    try {
      const slash = scope.get(m.slash.SlashCommandRegistry);
      const teamCmd = slash.commands.value.find((c: any) => c.name === "team");
      expect(teamCmd).toBeDefined();

      // Enable team mode
      teamCmd.execute("on");
      await new Promise((r) => setTimeout(r, 20));

      const toolCall = scope.get(m.toolCall.ToolCallService);
      expect(toolCall.tools.map((t: any) => t.name)).toContain("team_task_create");

      mockLlm.enqueue(async (ctx: any) => {
        ctx.toolCall(
          "team_task_create",
          {
            subject: "Edit src",
            description: "Update index.ts",
            write_scopes: ["src"],
          },
          { id: "t1" },
        );
      });
      mockLlm.enqueue(async (ctx: any) => {
        ctx.toolCall(
          "team_task_update",
          {
            task_id: "1",
            expected_revision: 1,
            action: "claim",
          },
          { id: "t2" },
        );
      });
      mockLlm.enqueue(async (ctx: any) => {
        ctx.toolCall(
          "team_task_update",
          {
            task_id: "1",
            expected_revision: 2,
            action: "complete",
          },
          { id: "t3" },
        );
      });
      mockLlm.enqueue(async (ctx: any) => {
        ctx.text("team task completed");
      });

      await runUserTurn(scope, "create and finish team task");

      const firstTeamReq = mockLlm.requests[0].request;
      const firstTeamSystem = firstTeamReq.messages
        .filter((msg: any) => msg instanceof m.llm.SystemMessage)
        .map((msg: any) => m.llm.extractText(msg.content))
        .join("\n\n");
      expect(firstTeamSystem).toContain("Agent Teams is available in this session.");

      const lastReq = mockLlm.requests.at(-1).request;
      const results = lastReq.messages
        .filter((msg: any) => msg instanceof m.llm.ToolResultMessage)
        .map((msg: any) => m.llm.extractText(msg.content));
      expect(results.some((r: string) => r.includes('"status":"completed"') && r.includes('"revision":3'))).toBe(true);

      // Disable team mode and verify retirement
      teamCmd.execute("off");
      await new Promise((r) => setTimeout(r, 20));
      expect(toolCall.tools.map((t: any) => t.name)).not.toContain("team_task_create");
    } finally {
      await root.dispose();
    }
  });
});
