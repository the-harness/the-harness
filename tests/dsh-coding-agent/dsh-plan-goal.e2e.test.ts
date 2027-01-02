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
import * as dshGoal from "../../packages/dsh-goal/src/index.ts";
import * as fs from "../../packages/fs/src/index.ts";
import * as images from "../../packages/image-storage/src/index.ts";
import * as linkedTree from "../../packages/linked-tree/src/index.ts";
import * as llm from "../../packages/llm/src/index.ts";
import * as llmRetrySetups from "../../packages/llm-retry/src/setups.ts";
import * as mcp from "../../packages/mcp/src/index.ts";
import * as mock from "../../packages/mock-llm/src/index.ts";
import * as providers from "../../packages/model-provider/src/index.ts";
import * as modelSelection from "../../packages/model-selection/src/index.ts";
import * as modelSelectionSetups from "../../packages/model-selection/src/setups.ts";
import * as piCompaction from "../../packages/pi-compaction/src/index.ts";
import * as rpc from "../../packages/rpc/src/index.ts";
import * as digest from "../../packages/session-digest/src/index.ts";
import * as chatTypes from "../../packages/session-digest/src/types.ts";
import * as instructions from "../../packages/session-instructions/src/index.ts";
import * as instructionsSetups from "../../packages/session-instructions/src/setups.ts";
import * as sessions from "../../packages/session-manager/src/index.ts";
import * as sessionSetups from "../../packages/session-manager/src/setups.ts";
import * as status from "../../packages/session-status/src/index.ts";
import * as statusSetups from "../../packages/session-status/src/setups.ts";
import * as skills from "../../packages/skills/src/index.ts";
import * as slash from "../../packages/slash-commands/src/index.ts";
import * as sqlite from "../../packages/sqlite/src/index.ts";
import * as stateSync from "../../packages/state-sync/src/index.ts";
import * as stream from "../../packages/stream/src/index.ts";
import * as subagent from "../../packages/subagent/src/index.ts";
import * as subagentSetups from "../../packages/subagent/src/setups.ts";
import * as toolCall from "../../packages/tool-call/src/index.ts";
import * as transport from "../../packages/transport/src/index.ts";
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
  sessionSetups,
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
  modelSelectionSetups,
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
  dshGoal,
  transport,
  rpc,
  stream,
  stateSync,
};

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "harness-dsh-mode-e2e-"));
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
    [m.transport.ServerTransport, m.transport.RootServerTransport],
    m.rpc.RpcServerService,
    m.stream.StreamServerService,
    m.stateSync.StateSyncServerService,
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
    id: "ws-mode",
    name: "dsh-mode-test",
    executors: [{ folders: [fs.OsFsPath.create({ harnessId: "local", path: workspaceDir })] }],
  };
  root.get(workspaces.WorkspaceCatalog).host.items.push(ws);
  root.setup(() => {
    const digestStore = di.optionalInject(m.digest.SessionDigestStore);
    const wsCatalog = di.inject(workspaces.WorkspaceCatalog);
    m.sessionSetups.useSessionTransportSetupHook();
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
        di.createDescriptor(interaction.SessionInteractionService, { id }),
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
        m.modelSelectionSetups.useModelSelectionSessionSync();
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
  const mainDigest = root.get(m.digest.SessionDigestStore).get("main");
  mainDigest.set(m.chatTypes.sessionWorkspaceIdField, ws.id);
  mainDigest.set(presets.sessionPresetField, root.get(presets.AgentPresetRegistry).presets.get("dsh" as never)!);
  const createdId = await root.get(sessions.SessionManager).create({
    id: "main",
  });
  const scope = root.get(sessions.SessionManager).sessions.get(createdId)?.scope;
  await scope.ready();
  const chatSession = scope.get(chat.ChatControlService);
  return { root, scope, chatSession, mockLlm, interactionHost: root.get(interaction.InteractionHostService) };
}

async function runUserTurn(targetScope: any, text: string) {
  const { llm, chatControl, context } = m;
  const ended = targetScope.get(chatControl.ChatControlService).waitForIdle();
  targetScope.get(context.Context).pending.push(
    llm.UserMessage.create({ content: [llm.TextBlock.create({ text })] }),
  );
  await ended;
}

describe("dsh plan and goal mode e2e", () => {
  it("enters plan mode via /plan, handles revision feedback, and exits on approval", async () => {
    const dir = makeTempDir();
    const { root, scope, mockLlm, interactionHost } = await createDshSession(dir);
    try {
      const slash = scope.get(m.slash.SlashCommandRegistry);
      const planCmd = slash.commands.value.find((c: any) => c.name === "plan");
      planCmd.execute();
      await new Promise((r) => setTimeout(r, 20));
      scope.get(m.chatControl.ChatControlService).resume();
      mockLlm.requests.length = 0;

      const toolCall = scope.get(m.toolCall.ToolCallService);
      expect(toolCall.tools.map((t: any) => t.name)).toContain("exit_plan_mode");

      // Step 1: missing # heading -> error, then valid # heading -> user approves
      mockLlm.enqueue(async (ctx: any) => {
        ctx.toolCall("exit_plan_mode", { plan: "no heading" }, { id: "p1" });
      });
      mockLlm.enqueue(async (ctx: any) => {
        ctx.toolCall("exit_plan_mode", { plan: "# Implementation Plan\n1. Step one" }, { id: "p2" });
      });
      mockLlm.enqueue(async (ctx: any) => {
        ctx.text("plan approved, ready to execute");
      });

      const turnPromise = runUserTurn(scope, "plan it");
      await new Promise<void>((resolve) => {
        const timer = setInterval(() => {
          const entries = interactionHost.active.items.get("main");
          if (entries && entries.length > 0) {
            clearInterval(timer);
            interactionHost.resolve(entries[0].id, {
              status: "resolved",
              data: { answers: [{ id: "plan-review", selected: ["Approve"] }] },
            });
            resolve();
          }
        }, 10);
      });
      await turnPromise;

      const req0 = mockLlm.requests[0].request;
      const systemText0 = req0.messages
        .filter((msg: any) => msg instanceof m.llm.SystemMessage)
        .map((msg: any) => m.llm.extractText(msg.content))
        .join("\n\n");
      expect(systemText0).toContain("You are in plan mode.");
      expect(systemText0).toContain("Plan mode is active. Follow the plan-mode instructions.");

      const req2 = mockLlm.requests[2].request;
      const results = req2.messages
        .filter((msg: any) => msg instanceof m.llm.ToolResultMessage)
        .map((msg: any) => m.llm.extractText(msg.content));
      expect(results.some((r: string) => r.includes("requires a non-empty markdown plan starting with a # heading"))).toBe(true);
      expect(results.some((r: string) => r.includes("Plan approved — plan mode exited"))).toBe(true);
    } finally {
      await root.dispose();
    }
  });

  it("creates goal, drives automatic <goal_round>, and completes with <goal_complete>", async () => {
    const dir = makeTempDir();
    const { root, scope, mockLlm } = await createDshSession(dir);
    try {
      // Turn 1: create_goal
      mockLlm.enqueue(async (ctx: any) => {
        ctx.toolCall("create_goal", { objective: "Finish milestone", max_goal_rounds: 5 }, { id: "g1" });
      });
      mockLlm.enqueue(async (ctx: any) => {
        ctx.text("goal created, starting work");
      });
      // Round 1 (auto-driven): get_goal -> update_goal(complete) -> closing text
      mockLlm.enqueue(async (ctx: any) => {
        ctx.toolCall("get_goal", {}, { id: "g2" });
      });
      mockLlm.enqueue(async (ctx: any) => {
        ctx.toolCall(
          "update_goal",
          {
            goal_id: scope.get(m.dshGoal.DshGoalService).state.value.goal.id,
            revision: 2,
            action: "complete",
          },
          { id: "g3" },
        );
      });
      mockLlm.enqueue(async (ctx: any) => {
        ctx.text("milestone completed");
      });

      await runUserTurn(scope, "finish this long-running milestone");

      // Wait for auto-driven goal round to finish
      const chatControl = scope.get(m.chatControl.ChatControlService);
      await new Promise<void>((resolve) => {
        const timer = setInterval(() => {
          const snap = scope.get(m.dshGoal.DshGoalService).state.value;
          if (snap?.goal.phase === "complete" && !chatControl.isRunning.value) {
            clearInterval(timer);
            resolve();
          }
        }, 20);
      });

      const roundReq = mockLlm.requests[2].request;
      const roundUserTexts = roundReq.messages
        .filter((msg: any) => msg instanceof m.llm.UserMessage)
        .map((msg: any) => m.llm.extractText(msg.content));
      expect(roundUserTexts.some((t: string) => t.includes("<goal_round>") && t.includes("Round: 1/5"))).toBe(true);

      const wrapReq = mockLlm.requests[4].request;
      const wrapUserTexts = wrapReq.messages
        .filter((msg: any) => msg instanceof m.llm.UserMessage)
        .map((msg: any) => m.llm.extractText(msg.content));
      expect(wrapUserTexts.some((t: string) => t.includes("<goal_complete>"))).toBe(true);
    } finally {
      await root.dispose();
    }
  });
});
