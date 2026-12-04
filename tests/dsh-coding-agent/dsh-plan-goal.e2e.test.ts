import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vite-plus/test";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

let harness: HarnessModules;
let m: Record<string, any>;
const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "harness-dsh-mode-e2e-"));
  tempDirs.push(dir);
  return dir;
}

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
      catalog: "/packages/session-catalog/src/index.ts",
      workspaces: "/packages/workspace-catalog/src/index.ts",
      images: "/packages/image-storage/src/index.ts",
      sqlite: "/packages/sqlite/src/index.ts",
      linkedTree: "/packages/linked-tree/src/index.ts",
      chat: "/packages/chat-session/src/index.ts",
      mcp: "/packages/mcp/src/index.ts",
      digest: "/packages/session-digest/src/index.ts",
      status: "/packages/session-status/src/index.ts",
      subagent: "/packages/subagent/src/index.ts",
      toolCall: "/packages/tool-call/src/index.ts",
      interaction: "/packages/user-interaction/src/index.ts",
      slash: "/packages/slash-commands/src/index.ts",
      dsh: "/packages/dsh-coding-agent/src/index.ts",
      dshGoal: "/packages/dsh-goal/src/index.ts",
    }).map(async ([k, p]) => [k, await harness.load(p)] as const),
  );
  m = Object.fromEntries(entries);
});

afterAll(async () => {
  await harness.close();
});

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

async function createDshSession(workspaceDir: string) {
  const { di, llm, providers, mock, presets, sessions, catalog, workspaces, images, sqlite, chat, subagent, interaction, dsh } = m;
  const root = di.createRootScope();
  root.provideAll([
    di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
    llm.LlmService,
    providers.ModelProviderManager,
    presets.AgentPresetRegistry,
    sessions.SessionManager,
    catalog.SessionCatalog,
    workspaces.WorkspaceCatalog,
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
    folders: [workspaceDir],
    instructions: "",
  };
  root.get(workspaces.WorkspaceCatalog).host.items.push(ws);
  root.setup(() => {
    root.get(sessions.SessionManager).useSessionSetup(({ id }: { id: string }) => {
      di.useServices([di.createDescriptor(interaction.SessionInteractionService, id)]);
    });
    chat.useChatSessions();
    subagent.useSubagents();
    dsh.useDshCodingAgentPreset();
  });

  const providerScope = root.get(providers.ModelProviderManager).create({ id: "mock" });
  providerScope.provide(
    llm.LlmProvider,
    di.createDescriptor(mock.ScriptedMockLlmProvider, {
      providerId: "mock",
      models: [{ id: "mock-model", name: "Mock", provider: "mock", contextWindow: 128000, maxTokens: 4096 }],
    }),
  );
  const mockLlm = providerScope.get(llm.LlmProvider);
  const created = root.get(catalog.SessionCatalog).create({
    id: "main",
    workspaceId: ws.id,
    modelId: "mock:mock-model",
    presetId: "dsh",
  });
  const scope = root.get(sessions.SessionManager).get(created.id);
  const chatSession = scope.get(chat.ChatSession);
  await chatSession.activate();
  return { root, scope, chatSession, mockLlm, interactionHost: root.get(interaction.InteractionHostService) };
}

async function runUserTurn(chatSession: any, text: string) {
  const { llm } = m;
  chatSession.pending.items.push(
    llm.UserMessage.create({ content: [llm.TextBlock.create({ text })] }),
  );
  for await (const _ of chatSession.stream()) {
    // drain
  }
}

describe("dsh plan and goal mode e2e", () => {
  it("enters plan mode via /plan, handles revision feedback, and exits on approval", async () => {
    const dir = makeTempDir();
    const { root, scope, chatSession, mockLlm, interactionHost } = await createDshSession(dir);
    try {
      const slash = scope.get(m.slash.SlashCommandRegistry);
      const planCmd = slash.commands.value.find((c: any) => c.name === "plan");
      planCmd.execute();
      await new Promise((r) => setTimeout(r, 20));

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

      const turnPromise = runUserTurn(chatSession, "plan it");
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
      expect(req0.systemPrompt).toContain("You are in plan mode.");
      expect(req0.systemPrompt).toContain("Plan mode is active. Follow the plan-mode instructions.");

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
    const { root, scope, chatSession, mockLlm } = await createDshSession(dir);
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

      await runUserTurn(chatSession, "finish this long-running milestone");

      // Wait for auto-driven goal round to finish
      await new Promise<void>((resolve) => {
        const timer = setInterval(() => {
          const snap = scope.get(m.dshGoal.DshGoalService).state.value;
          if (snap?.goal.phase === "complete" && chatSession.status.value.runId === null) {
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
