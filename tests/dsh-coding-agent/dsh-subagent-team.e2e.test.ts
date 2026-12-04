import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vite-plus/test";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

let harness: HarnessModules;
let m: Record<string, any>;
const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "harness-dsh-team-e2e-"));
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
      dshTeam: "/packages/dsh-team/src/index.ts",
      dshSubagent: "/packages/dsh-subagent/src/index.ts",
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
    id: "ws-team",
    name: "dsh-team-test",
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
  void chatSession.context;
  return { root, scope, chatSession, mockLlm };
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

async function executeTool(scope: any, name: string, args: Record<string, unknown>) {
  const [result] = await scope.get(m.toolCall.ToolCallService).execute([
    m.llm.ToolCallBlock.create({ id: crypto.randomUUID(), name, arguments: JSON.stringify(args) }),
  ]);
  expect(result.isError).toBe(false);
  return m.llm.extractText(result.content);
}

async function finishRun(chat: any) {
  for await (const event of chat.attach()) expect(event.type).not.toBe("error");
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
      await finishRun(worker.chat);

      const childUserTexts = mockLlm.requests[0].request.messages
        .filter((msg: any) => msg instanceof m.llm.UserMessage)
        .map((msg: any) => m.llm.extractText(msg.content)).join("\n");
      expect(childUserTexts).toContain('Your name is "worker".');
      expect(childUserTexts).toContain("You are a delegated subagent:");
      expect(childUserTexts).toContain("Your final answer is delivered automatically");
      await finishRun(chatSession);
      const parentInputs = (request: number) => mockLlm.requests[request].request.messages
        .filter((msg: any) => msg instanceof m.llm.UserMessage)
        .map((msg: any) => m.llm.extractText(msg.content)).join("\n");
      expect(parentInputs(1)).toContain("Background subagent worker finished");
      expect(parentInputs(1)).toContain("worker finished inspection");

      mockLlm.enqueue("worker received follow-up", "parent received follow-up result");
      await executeTool(scope, "send_message", { agent: "worker", message: "Check again" });
      await finishRun(worker.chat);
      await finishRun(chatSession);
      expect(parentInputs(3)).toContain("worker received follow-up");

      const restored = await createDshSession(makeTempDir());
      try {
        const summary = root.get(m.catalog.SessionCatalog).get(worker.id);
        restored.root.get(m.catalog.SessionCatalog).restore([{ ...summary, id: "restored-worker" }]);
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
      chatSession.pending.items.push(m.llm.UserMessage.create({ content: [m.llm.TextBlock.create({ text: "Wait" })] }));
      chatSession.start();
      await gate.arrived;

      const update = { toolCalls: [{ name: "send_message", arguments: { agent: "lead", message: "Progress" } }] };
      mockLlm.enqueue(update, "duplicate closing reply");
      await agents.send(worker, "Send the update");
      mockLlm.enqueue(update, { toolCalls: [{ name: "list_agents", arguments: {} }] }, "new finding");
      await agents.send(worker, "Send the update and inspect the roster");

      mockLlm.enqueue(update, () => {
        worker.chat.pending.items.push(m.llm.UserMessage.create({
          content: [m.llm.TextBlock.create({ text: "One more question" })],
        }));
        return "interim reply";
      }, "answer to the new question");
      await agents.send(worker, "Send an update");

      const notices = chatSession.context.pending.filter((msg: any) => msg instanceof m.llm.UserMessage)
        .map((msg: any) => m.llm.extractText(msg.content));
      expect(notices.some((s: string) => s.includes("its closing message is omitted"))).toBe(true);
      expect(notices.some((s: string) => s.includes("Its closing message:\n\nnew finding"))).toBe(true);
      expect(notices.some((s: string) => s.includes("Its closing message:\n\nanswer to the new question"))).toBe(true);
      expect(notices.join("\n")).not.toContain("duplicate closing reply");
    } finally {
      chatSession.abort();
      gate.release();
      await finishRun(chatSession);
      root.dispose();
    }
  });

  it("waits for queued and newly started children and releases waiters with their session", async () => {
    const { root, scope, chatSession, mockLlm } = await createDshSession(makeTempDir());
    const agents = scope.get(m.subagent.SubagentService);
    const manager = root.get(m.sessions.SessionManager);
    const tree = scope.get(m.dshSubagent.DshSubagentService);
    const catalog = root.get(m.catalog.SessionCatalog);
    const gatedReply = () => {
      const gate = new m.mock.MockGate();
      mockLlm.enqueue(async ({ signal }: { signal: AbortSignal }) => {
        await gate.wait(signal);
        return "done";
      });
      return gate;
    };
    const parentGate = gatedReply();
    const parentRun = runUserTurn(chatSession, "Wait for the workers");
    try {
      await parentGate.arrived;
      await tree.waitForTreeWork();
      const worker = await agents.create({ name: "worker" });
      const firstGate = gatedReply();
      const firstRun = runUserTurn(worker.chat, "First");
      await firstGate.arrived;
      let treeIdle = false;
      void tree.waitForTreeWork().then(() => { treeIdle = true; });

      const workerTree = manager.get(worker.id).get(m.dshSubagent.DshSubagentService);
      let workerWaitEnded = false;
      void workerTree.waitForTreeWork().then(() => { workerWaitEnded = true; });
      const nextGate = gatedReply();
      worker.chat.queue.items.push(m.llm.UserMessage.create({
        content: [m.llm.TextBlock.create({ text: "Next" })],
      }));
      firstGate.release();
      await firstRun;
      await nextGate.arrived;
      expect(treeIdle).toBe(false);

      const late = await agents.create({ name: "late" });
      const lateGate = gatedReply();
      const lateRun = runUserTurn(late.chat, "Work in parallel");
      await lateGate.arrived;
      nextGate.release();
      await finishRun(worker.chat);
      expect(treeIdle).toBe(false);
      expect(workerWaitEnded).toBe(false);

      catalog.remove(worker.id);
      await Promise.resolve();
      expect(workerWaitEnded).toBe(true);
      expect(treeIdle).toBe(false);
      catalog.remove(late.id);
      await lateRun;
      expect(treeIdle).toBe(true);
    } finally {
      chatSession.abort();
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

      await runUserTurn(chatSession, "create and finish team task");

      const firstTeamReq = mockLlm.requests[0].request;
      expect(firstTeamReq.systemPrompt).toContain("Agent Teams is available in this session.");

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
