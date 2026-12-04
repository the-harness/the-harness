import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vite-plus/test";
import { createHarnessModules, type HarnessModules } from "../helpers/harness-modules.ts";

let harness: HarnessModules;
let m: Record<string, any>;
const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "harness-dsh-e2e-"));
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
      dshCompaction: "/packages/dsh-compaction/src/index.ts",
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
    id: "ws-dsh",
    name: "dsh-test",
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
      await runUserTurn(chatSession, "please use /hello-skill");

      const req = mockLlm.requests[0].request;
      expect(req.systemPrompt).toContain("You are an AI agent powered by DeepSeek Harness.");
      expect(req.systemPrompt).toContain("You are a coding agent powered by the mock-model model.");
      expect(req.systemPrompt).toContain("Check the [exit code: N] marker on every bash result");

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
    const { root, chatSession, mockLlm, interactionHost } = await createDshSession(dir);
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

      await runUserTurn(chatSession, "run tools");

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

      const turnPromise = runUserTurn(chatSession, "ask me");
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
      await runUserTurn(chatSession, "step 1");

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
