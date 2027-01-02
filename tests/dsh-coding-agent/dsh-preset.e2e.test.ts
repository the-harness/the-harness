import { brand } from "@harness/brand";
import type { ModelProviderId } from "@harness/model";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
import * as dshCompaction from "../../packages/dsh-compaction/src/index.ts";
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
  dshCompaction,
  transport,
  rpc,
  stream,
  stateSync,
};

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "harness-dsh-e2e-"));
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
    id: "ws-dsh",
    name: "dsh-test",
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
      models: [
        {
          id: "mock-model",
          name: "Mock Model",
          provider: "mock",
          contextWindow: 128000,
          maxTokens: 4096,
        },
      ],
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

describe("dsh preset e2e", () => {
  it("builds dsh system prompt, runtime context, AGENTS.md, skills, and excludes office/ptc/cua/workflow", async () => {
    const dir = makeTempDir();
    writeFileSync(join(dir, "AGENTS.md"), "Always run checks before finishing.", "utf8");
    const skillDir = join(dir, ".dsh", "skills", "hello-skill");
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(
      join(skillDir, "SKILL.md"),
      "---\nname: hello-skill\ndescription: Say hello properly\n---\nGreet the user warmly.",
      "utf8",
    );

    const { root, scope, chatSession, mockLlm } = await createDshSession(dir);
    try {
      const toolCall = scope.get(m.toolCall.ToolCallService);
      const toolNames = toolCall.tools.map((t: any) => t.name);

      expect(toolNames).toContain("bash");
      expect(toolNames).toContain("read");
      expect(toolNames).toContain("write");
      expect(toolNames).toContain("edit");
      expect(toolNames).toContain("glob");
      expect(toolNames).toContain("grep");
      expect(toolNames).toContain("subagent");
      expect(toolNames).toContain("subagent_fork");
      expect(toolNames).toContain("get_goal");

      // Excluded capabilities must not be present
      for (const excluded of ["office", "ptc", "cua", "workflow", "execute_ptc"]) {
        expect(toolNames.some((n: string) => n.includes(excluded))).toBe(false);
      }

      mockLlm.enqueue(async (ctx: any) => {
        ctx.text("ok");
      });
      await runUserTurn(scope, "please use /hello-skill");

      const req = mockLlm.requests[0].request;
      const systemText = req.messages
        .filter((msg: any) => msg instanceof m.llm.SystemMessage)
        .map((msg: any) => m.llm.extractText(msg.content))
        .join("\n\n");
      expect(systemText).toContain("You are an AI agent powered by DeepSeek Harness.");
      expect(systemText).toContain("You are a coding agent powered by the mock-model model.");
      expect(systemText).toContain("Check the [exit code: N] marker on every bash result");

      const userTexts = req.messages
        .filter((msg: any) => msg instanceof m.llm.UserMessage)
        .map((msg: any) => m.llm.extractText(msg.content));
      expect(userTexts.some((t: string) => t.includes("Current working directory:"))).toBe(true);
      expect(userTexts.some((t: string) => t.includes('Your name is "lead".'))).toBe(true);
      expect(userTexts.some((t: string) => t.includes("Always run checks before finishing."))).toBe(true);
      expect(userTexts.some((t: string) => t.includes("<available_skills>"))).toBe(true);
      expect(userTexts.some((t: string) => t.includes('<skill_content name="hello-skill">'))).toBe(true);
      expect(userTexts.some((t: string) => t.includes("Time sampled while preparing turn"))).toBe(true);
    } finally {
      await root.dispose();
    }
  });

  it("executes fs, search, bash, todo_write, and ask_user_question tools end-to-end", async () => {
    const dir = makeTempDir();
    const { root, scope, mockLlm, interactionHost } = await createDshSession(dir);
    try {
      // Turn 1: write -> read -> edit -> glob -> grep -> bash -> todo_write
      mockLlm.enqueue(async (ctx: any) => {
        ctx.toolCall("write", { file_path: "a.txt", content: "hello\nworld\n" }, { id: "call-write" });
      });
      mockLlm.enqueue(async (ctx: any) => {
        ctx.toolCall("read", { file_path: "a.txt" }, { id: "call-read" });
      });
      mockLlm.enqueue(async (ctx: any) => {
        ctx.toolCall(
          "edit",
          {
            file_path: "a.txt",
            old_string: "world",
            new_string: "dsh",
          },
          { id: "call-edit" },
        );
      });
      mockLlm.enqueue(async (ctx: any) => {
        ctx.toolCall("glob", { pattern: "*.txt" }, { id: "call-glob" });
        ctx.toolCall("grep", { pattern: "dsh" }, { id: "call-grep" });
        ctx.toolCall(
          "bash",
          {
            description: "Echo test output",
            command: "echo hi && exit 0",
          },
          { id: "call-bash" },
        );
        ctx.toolCall(
          "todo_write",
          {
            todos: [{ content: "Verify tools", status: "completed" }],
          },
          { id: "call-todo" },
        );
      });
      mockLlm.enqueue(async (ctx: any) => {
        ctx.text("all tools done");
      });

      await runUserTurn(scope, "run tools");

      expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("hello\ndsh\n");
      const lastReq = mockLlm.requests.at(-1).request;
      const toolResults = lastReq.messages
        .filter((msg: any) => msg instanceof m.llm.ToolResultMessage)
        .map((msg: any) => m.llm.extractText(msg.content));

      expect(toolResults.some((t: string) => t.includes("<path>a.txt</path>") && t.includes("1: hello"))).toBe(true);
      expect(toolResults.some((t: string) => t.includes("The file a.txt has been updated successfully."))).toBe(true);
      expect(toolResults.some((t: string) => t.includes("Line 2: dsh"))).toBe(true);
      expect(toolResults.some((t: string) => t.includes("Updated todo list: 0 pending, 0 in progress, 1 completed."))).toBe(true);

      // Turn 2: ask_user_question resolved via InteractionHostService
      mockLlm.enqueue(async (ctx: any) => {
        ctx.toolCall(
          "ask_user_question",
          {
            questions: [
              {
                id: "q1",
                question: "Pick mode?",
                options: [{ label: "Fast" }, { label: "Safe" }],
              },
            ],
          },
          { id: "call-ask" },
        );
      });
      mockLlm.enqueue(async (ctx: any) => {
        ctx.text("answered");
      });

      const turnPromise = runUserTurn(scope, "ask me");
      await new Promise<void>((resolve) => {
        const timer = setInterval(() => {
          const entries = interactionHost.active.items.get("main");
          if (entries && entries.length > 0) {
            clearInterval(timer);
            interactionHost.resolve(entries[0].id, {
              status: "resolved",
              data: { answers: [{ id: "q1", selected: ["Fast"] }] },
            });
            resolve();
          }
        }, 10);
      });
      await turnPromise;

      const askReq = mockLlm.requests.at(-1).request;
      const askResult = askReq.messages
        .filter((msg: any) => msg instanceof m.llm.ToolResultMessage && msg.toolCallId === "call-ask")
        .map((msg: any) => m.llm.extractText(msg.content))[0];
      expect(JSON.parse(askResult)).toEqual({ answers: [{ id: "q1", selected: ["Fast"] }] });
    } finally {
      await root.dispose();
    }
  });

  it("compacts conversation with tool result pruning and <compacted-summary>", async () => {
    const dir = makeTempDir();
    const { root, scope, chatSession, mockLlm } = await createDshSession(dir);
    try {
      const bigText = "x".repeat(10000);
      writeFileSync(join(dir, "big.txt"), bigText, "utf8");

      mockLlm.enqueue(async (ctx: any) => {
        ctx.toolCall("bash", { description: "Print big output", command: "cat big.txt" }, { id: "call-big" });
      });
      mockLlm.enqueue(async (ctx: any) => {
        ctx.text("read big output");
      });
      await runUserTurn(scope, "step 1");

      mockLlm.enqueue(async (ctx: any) => {
        ctx.text("## Primary Request and Intent\n- Test compaction\n\n## Key Technical Concepts\n- (none)\n\n## Files and Code\n- big.txt\n\n## Errors and Fixes\n- (none)\n\n## Pending Jobs\n- (none)\n\n## Current Work\n- Done\n\n## Next Step\n- (none)\n\n## Critical Context\n- (none)");
      });

      const compaction = scope.get(m.dshCompaction.DshCompactionService);
      const slice = await compaction.compact({ retainRatio: 0 });
      expect(slice).toBeDefined();
      const summaryText = m.llm.extractText(slice.messages[0].content);
      expect(summaryText).toContain("<compacted-summary>");
      expect(summaryText).toContain("Test compaction");
    } finally {
      await root.dispose();
    }
  });
});
