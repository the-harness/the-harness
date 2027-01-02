import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { brand } from "@harness/brand";
import type { ModelId, ModelProviderId } from "@harness/model";
import { effectScope, type EffectScope } from "reactivity";
import { AgentLoop, StopField } from "../../packages/agent-loop/src/index.ts";
import { AgentsMdService } from "../../packages/agents-md/src/index.ts";
import { Context } from "../../packages/context/src/index.ts";
import { ContextSizeService } from "../../packages/context-size/src/index.ts";
import { CwdService } from "../../packages/cwd/src/index.ts";
import { createDescriptor, Scope, useServices } from "../../packages/di/src/index.ts";
import {
  extractText,
  SystemMessage,
  TextBlock,
  ToolResultMessage,
  UserMessage,
} from "../../packages/llm/src/index.ts";
import {
  LlmModelInfo,
  ModelContextWindowField,
  ModelInputModalitiesField,
  ModelMaxTokensField,
  ModelOutputModalitiesField,
  TextModality,
} from "../../packages/model/src/index.ts";
import { LinkedTree } from "../../packages/linked-tree/src/index.ts";
import { McpService } from "../../packages/mcp/src/index.ts";
import { ScriptedMockLlmProvider } from "../../packages/mock-llm/src/index.ts";
import {
  ModelProvider,
  ModelProviderManager,
} from "../../packages/model-provider/src/index.ts";
import {
  ModelSystemPromptUpdateField,
  projectSystemPrompt,
} from "../../packages/llm-system-prompt/src/index.ts";
import {
  ModelSelectionService,
  ReasoningCapabilityField,
  ReasoningField,
} from "../../packages/model-selection/src/index.ts";
import { useCompactionNotice } from "../../packages/compaction-notice/src/setups.ts";
import { useContextSize } from "../../packages/context-size/src/setups.ts";
import { useCompactionHandleErrorHook } from "../../packages/pi-compaction/src/setups.ts";
import { ModelInput } from "../../packages/model-input/src/index.ts";
import { PiPromptService } from "../../packages/pi-prompt/src/index.ts";
import {
  usePiAgentsMdSearchDir,
  usePiCompactionBudgetHook,
  usePiLegacyPromptCompactionFilterHook,
  usePiProjectSkillsRoot,
  usePiPromptPrepareMessagesHook,
  usePiUserSkillsRoot,
} from "../../packages/pi-prompt/src/setups.ts";
import { AddToolMessage } from "../../packages/tool-call/src/index.ts";
import {
  useToolCallBatchDedupHook,
  useToolCallCompaction,
  useToolCallDeclarationsHook,
  useToolCallExecuteHook,
} from "../../packages/tool-call/src/setups.ts";
import { PiCompactionService, PiModelInput } from "../../packages/pi-compaction/src/index.ts";
import {
  useBashTool,
  useEditTool,
  useFindTool,
  useGrepTool,
  useLsTool,
  useReadTool,
  useWriteTool,
} from "../../packages/pi-tools/src/setups.ts";
import { SkillsService } from "../../packages/skills/src/index.ts";
import { SqliteService } from "../../packages/sqlite/src/index.ts";
import { ToolCallService } from "../../packages/tool-call/src/index.ts";
import { ExtensibleFields } from "../../packages/variants/src/index.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "harness-pi-align-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

async function createHarness(cwd: string, systemPromptUpdate?: "in-history" | "leading-only") {
  const modelInfo = LlmModelInfo.create({
    id: brand<ModelId>("mock-model"),
    name: "Mock",
    provider: brand<ModelProviderId>("mock"),
  })
    .set(ModelInputModalitiesField, [TextModality.create()])
    .set(ModelOutputModalitiesField, [TextModality.create()])
    .set(ModelContextWindowField, 100000)
    .set(ModelMaxTokensField, 4096)
    .set(ReasoningCapabilityField, { supported: true });
  if (systemPromptUpdate !== undefined) {
    modelInfo.set(ModelSystemPromptUpdateField, systemPromptUpdate);
  }
  const mockProvider = createDescriptor(ScriptedMockLlmProvider, {
    providerId: brand<ModelProviderId>("mock"),
    models: [modelInfo],
  });

  const root = Scope.createRoot();
  root.provideAll([
    ModelProviderManager,
    McpService,
    LinkedTree,
    createDescriptor(SqliteService, { path: ":memory:" }),
  ]);
  const providerScope = root
    .get(ModelProviderManager)
    .createProviderScope(brand<ModelProviderId>("mock"));
  providerScope.provide(ModelProvider, mockProvider);
  const mock = providerScope.get(ModelProvider) as ScriptedMockLlmProvider;

  const agentScope = root.createChild();
  agentScope.provideAll([
    Context,
    ContextSizeService,
    PiCompactionService,
    ToolCallService,
    AgentsMdService,
    SkillsService,
    createDescriptor(CwdService, cwd),
    ModelSelectionService,
    [ModelInput, PiModelInput],
    AgentLoop,
  ]);
  const modelSelection = agentScope.get(ModelSelectionService);
  modelSelection.select(brand<ModelId>("mock-model"));
  modelSelection.modelScope?.getOptional(ExtensibleFields)?.set(ReasoningField, "high");
  const setups: Record<string, () => void> = {
    read: useReadTool,
    bash: useBashTool,
    edit: useEditTool,
    write: useWriteTool,
    grep: useGrepTool,
    find: useFindTool,
    ls: useLsTool,
  };
  let toolScope: Scope | undefined;
  function setTools(names: string[]): void {
    toolScope?.dispose();
    const next = agentScope.createChild();
    next.setup(() => {
      for (const name of names) setups[name]!();
    });
    toolScope = next;
  }
  agentScope.setup(() => {
    useServices([PiPromptService]);
    useCompactionNotice();
    useContextSize();
    usePiAgentsMdSearchDir();
    usePiUserSkillsRoot();
    usePiProjectSkillsRoot();
    usePiPromptPrepareMessagesHook();
    usePiLegacyPromptCompactionFilterHook();
    usePiCompactionBudgetHook();
    useCompactionHandleErrorHook();
    useToolCallDeclarationsHook();
    useToolCallBatchDedupHook();
    useToolCallExecuteHook();
    useToolCallCompaction();
  });
  setTools(["read", "bash", "edit", "write"]);
  await root.ready();
  await agentScope.ready();

  return {
    root,
    mock,
    setTools,
    context: agentScope.get(Context),
    loop: agentScope.get(AgentLoop),
  };
}

async function runTurn(context: Context, loop: AgentLoop): Promise<void> {
  while (loop.shouldSend()) await loop.run();
  expect(context.state.get(StopField)).toBeUndefined();
}

describe("pi-coding-agent model-visible surface alignment", () => {
  it("matches pi XML system prompt structure, AGENTS.md, skills, and tool order", async () => {
    const cwd = makeTempDir();
    writeFileSync(join(cwd, "AGENTS.md"), "Always prefer strict TypeScript.", "utf-8");
    const skillDir = join(cwd, ".pi", "skills", "demo-skill");
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(
      join(skillDir, "SKILL.md"),
      "---\nname: demo-skill\ndescription: Demo skill description\n---\n\n# Demo\n",
      "utf-8",
    );

    const { root, mock, context, loop } = await createHarness(cwd);
    try {
      mock.enqueue({ text: "ok" });
      context.pending.push(UserMessage.create({ content: [TextBlock.create({ text: "hi" })],  }));
      await runTurn(context, loop);

      const req = mock.requests[0]!.request;
      const sys = projectSystemPrompt(req.messages, false).systemPrompt ?? "";
      expect(
        sys.startsWith(
          "You are a coding assistant running inside pi, a coding agent harness. Help users inspect files, run commands, and modify code.",
        ),
      ).toBe(true);
      expect(sys).toContain("<tools>\n");
      expect(sys).toContain("Additional tools may be available.\n</tools>");
      expect(sys).toContain("<rules>\n- Use bash for file operations like ls, rg, find");
      expect(sys).toContain(
        "You can inspect PI_* environment variables for current model and session details.",
      );
      expect(sys).toContain("<project_context>\nProject-specific instructions and guidelines:");
      expect(sys).toContain("Always prefer strict TypeScript.");
      expect(sys).toContain("<skills>");
      expect(sys).toContain("<name>demo-skill</name>");
      expect(sys).toContain(`<cwd>\n${cwd.replaceAll("\\", "/")}\n</cwd>`);

      expect(
        req.messages
          .filter((m): m is AddToolMessage => m instanceof AddToolMessage)
          .map((m) => m.tool.name),
      ).toEqual(["read", "bash", "edit", "write"]);
    } finally {
      root.dispose();
    }
  });

  it("matches pi tool outputs for write, read, edit (including legacy args), bash PI_* env, and unknown tools", async () => {
    const cwd = makeTempDir();
    const { root, mock, context, loop } = await createHarness(cwd);
    try {
      mock.enqueue(
        {
          toolCalls: [
            { id: "c1", name: "write", arguments: { path: "a.txt", content: "hello\nworld\n" } },
            { id: "c2", name: "nonexistent", arguments: {} },
          ],
        },
        {
          toolCalls: [
            { id: "c3", name: "read", arguments: { path: "a.txt" } },
            {
              id: "c4",
              name: "edit",
              arguments: { path: "a.txt", oldText: "world", newText: "pi" },
            },
            {
              id: "c5",
              name: "bash",
              arguments: {
                command: 'printf "%s|%s|%s" "$PI_PROVIDER" "$PI_MODEL" "$PI_REASONING_LEVEL"',
              },
            },
          ],
        },
        { text: "done" },
      );

      context.pending.push(UserMessage.create({ content: [TextBlock.create({ text: "run" })],  }));
      await runTurn(context, loop);

      const allToolResults = mock.requests
        .at(-1)!
        .request.messages.filter((m): m is ToolResultMessage => m instanceof ToolResultMessage);
      const byId = new Map(allToolResults.map((m) => [m.toolCallId, m]));

      expect(extractText(byId.get("c1")!.content)).toBe("Successfully wrote to a.txt");
      expect(byId.get("c2")!.isError).toBe(true);
      expect(extractText(byId.get("c2")!.content)).toBe("Tool nonexistent not found");
      expect(extractText(byId.get("c3")!.content)).toBe("hello\nworld\n");
      expect(extractText(byId.get("c4")!.content)).toBe(
        "Successfully replaced 1 block(s) in a.txt.",
      );
      expect(extractText(byId.get("c5")!.content)).toBe("mock|mock-model|high");
    } finally {
      root.dispose();
    }
  });

  it("emits incremental system prompt section updates without mutating initial systemPrompt", async () => {
    const cwd = makeTempDir();
    const { root, setTools, mock, context, loop } = await createHarness(cwd, "in-history");
    try {
      mock.enqueue({ text: "first" });
      context.pending.push(
        SystemMessage.create({
          content: [
            TextBlock.create({ text: "Keep the workspace instructions in every request." }),
          ],
        }),
        UserMessage.create({ content: [TextBlock.create({ text: "turn 1" })],  }),
      );
      await runTurn(context, loop);

      const firstSystemPrompt = projectSystemPrompt(
        mock.requests[0]!.request.messages,
        true,
      ).systemPrompt;

      setTools(["read", "bash", "edit", "write", "grep"]);

      mock.enqueue({ text: "second" });
      context.pending.push(UserMessage.create({ content: [TextBlock.create({ text: "turn 2" })],  }));
      await runTurn(context, loop);

      const secondProjected = projectSystemPrompt(mock.requests[1]!.request.messages, true);
      expect(firstSystemPrompt).toContain("Keep the workspace instructions in every request.");
      expect(firstSystemPrompt).not.toContain("- grep:");
      expect(secondProjected.systemPrompt).toBe(firstSystemPrompt);
      const update = secondProjected.messages
        .filter((message): message is SystemMessage => message instanceof SystemMessage)
        .at(-1);
      expect(extractText(update?.content ?? [])).toContain("- grep: Search file contents");
    } finally {
      root.dispose();
    }
  });
});
