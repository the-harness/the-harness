import { brand } from "@harness/brand";
import type { ModelId, ModelProviderId } from "@harness/model";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vite-plus/test";
import { z } from "zod";
import { createHarnessModules } from "../helpers/harness-modules.ts";

it("estimates CJK text, anchors context size on provider usage, and accounts for tool definitions", async () => {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  const directory = mkdtempSync(join(artifacts, "context-estimation-"));
  const harness = await createHarnessModules();
  try {
    const [
      { AgentLoop },
      { Context },
      { ContextSizeService },
      { useContextSize },
      { createDescriptor, Scope },
      { LinkedTree },
      {
        AssistantMessage,
        CacheReadTokensField,
        CacheWriteTokensField,
        FunctionToolDeclaration,
        InputTokensField,
        LlmUsage,
        OutputTokensField,
        SystemMessage,
        TextBlock,
        ThinkingBlock,
        ToolCallBlock,
        ToolResultMessage,
        UserMessage,
      },
      { AddToolMessage, RemoveToolMessage },
      { ScriptedMockLlmProvider },
      { ModelProvider, ModelProviderManager },
      { ModelSelectionService },
      { DshCompactionService, pruneToolResults },
      { PiCompactionService },
      { SqliteService },
      { ToolCallService, functionTool },
    ] = await Promise.all([
      harness.load<typeof import("../../packages/agent-loop/src/index.ts")>(
        "/packages/agent-loop/src/index.ts",
      ),
      harness.load<typeof import("../../packages/context/src/index.ts")>(
        "/packages/context/src/index.ts",
      ),
      harness.load<typeof import("../../packages/context-size/src/index.ts")>(
        "/packages/context-size/src/index.ts",
      ),
      harness.load<typeof import("../../packages/context-size/src/setups.ts")>(
        "/packages/context-size/src/setups.ts",
      ),
      harness.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
      harness.load<typeof import("../../packages/linked-tree/src/index.ts")>(
        "/packages/linked-tree/src/index.ts",
      ),
      harness.load<typeof import("../../packages/llm/src/index.ts")>("/packages/llm/src/index.ts"),
      harness.load<typeof import("../../packages/llm-tool-update/src/index.ts")>(
        "/packages/llm-tool-update/src/index.ts",
      ),
      harness.load<typeof import("../../packages/mock-llm/src/index.ts")>(
        "/packages/mock-llm/src/index.ts",
      ),
      harness.load<typeof import("../../packages/model-provider/src/index.ts")>(
        "/packages/model-provider/src/index.ts",
      ),
      harness.load<typeof import("../../packages/model-selection/src/index.ts")>(
        "/packages/model-selection/src/index.ts",
      ),
      harness.load<typeof import("../../packages/dsh-compaction/src/index.ts")>(
        "/packages/dsh-compaction/src/index.ts",
      ),
      harness.load<typeof import("../../packages/pi-compaction/src/index.ts")>(
        "/packages/pi-compaction/src/index.ts",
      ),
      harness.load<typeof import("../../packages/sqlite/src/index.ts")>(
        "/packages/sqlite/src/index.ts",
      ),
      harness.load<typeof import("../../packages/tool-call/src/index.ts")>(
        "/packages/tool-call/src/index.ts",
      ),
    ]);

    const standaloneScope = Scope.createRoot();
    standaloneScope.provide(ContextSizeService);
    const sizeService = standaloneScope.get(ContextSizeService);
    try {
      // 1. 8-feature prior text & message estimation (CJK, ASCII, framing)
      expect(sizeService.sizeOf(UserMessage.create({ content: [TextBlock.create({ text: "\u4f60\u597d\u4e16\u754c" })] }))).toBe(8);
      expect(sizeService.sizeOf(UserMessage.create({ content: [TextBlock.create({ text: "hello\u4f60\u597d" })] }))).toBe(7);
      expect(
        sizeService.sizeOf(
          AssistantMessage.create({
            provider: "mock",
            model: "mock",
            content: [
              ThinkingBlock.create({ thinking: "\u601d\u8003\u8fc7\u7a0b" }),
              TextBlock.create({ text: "\u56de\u7b54\u5185\u5bb9" }),
              ToolCallBlock.create({
                id: "call_1" as never,
                name: "read_file",
                arguments: '{"path":"\u6d4b\u8bd5.ts"}',
              }),
            ],
          }),
        ),
      ).toBe(30);

      // 2. Folded tool & system prompt estimation without anchor (no double counting)
      const toolA = FunctionToolDeclaration.create({
        name: "search_code",
        description: "Search source files in the repository",
        parameters: { type: "object", properties: { query: { type: "string" } } },
      });
      const toolB = FunctionToolDeclaration.create({
        name: "obsolete_tool",
        description: "Removed tool that should not be counted",
        parameters: { type: "object", properties: {} },
      });
      const sysOld = SystemMessage.create({
        sectionId: "env",
        content: [TextBlock.create({ text: "old environment section that gets replaced" })],
      });
      const sysNew = SystemMessage.create({
        sectionId: "env",
        content: [TextBlock.create({ text: "new env" })],
      });
      const userQuestion = UserMessage.create({ content: [TextBlock.create({ text: "\u4e2d\u6587\u63d0\u95ee" })] });
      const toolAAdd = AddToolMessage.create({
        tool: toolA,
        content: [TextBlock.create({ text: JSON.stringify(toolA) })],
      });
      const unanchoredMessages = [
        sysOld,
        sysNew,
        AddToolMessage.create({
          tool: toolB,
          content: [TextBlock.create({ text: JSON.stringify(toolB) })],
        }),
        RemoveToolMessage.create({ toolName: "obsolete_tool", content: [] }),
        toolAAdd,
        userQuestion,
      ];
      const unanchored = sizeService.contextSize(unanchoredMessages);
      expect(unanchored).toBe(
        sizeService.sizeOf(sysNew) +
          sizeService.contextSize([toolAAdd]) +
          sizeService.sizeOf(userQuestion),
      );
    } finally {
      standaloneScope.dispose();
    }

    // 3. End-to-end usage anchoring, tool overhead, compaction invalidation, and SQLite persistence
    const dbPath = join(directory, "history.sqlite");
    const sampleTool = functionTool({
      name: "read_file",
      description: "Read a file from disk with full line numbers and metadata",
      parameters: z.object({ path: z.string() }),
      execute: async () => [],
    });

    const openScope = async () => {
      const root = Scope.createRoot();
      root.provideAll([
        LinkedTree,
        ModelProviderManager,
        createDescriptor(SqliteService, { path: dbPath }),
      ]);
      const providerScope = root
        .get(ModelProviderManager)
        .createProviderScope(brand<ModelProviderId>("mock"));
      providerScope.provide(ModelProvider, createDescriptor(ScriptedMockLlmProvider));
      const provider = providerScope.get(ModelProvider) as InstanceType<
        typeof ScriptedMockLlmProvider
      >;
      const agent = root.createChild({ id: "session" });
      agent.provideAll([
        AgentLoop,
        Context,
        ContextSizeService,
        ModelSelectionService,
        ToolCallService,
        PiCompactionService,
        DshCompactionService,
      ]);
      agent.get(ModelSelectionService).select(brand<ModelId>("mock"));
      agent.setup(useContextSize);
      agent.setup(() => agent.get(ToolCallService).useTool(sampleTool));
      await root.ready();
      await agent.ready();
      return { root, agent, provider, db: root.get(SqliteService) };
    };

    const first = await openScope();
    try {
      const context = first.agent.get(Context);
      const piCompaction = first.agent.get(PiCompactionService);
      const dshCompaction = first.agent.get(DshCompactionService);

      // Before first LLM response: includes pending user message + registered tool definition
      const firstUser = UserMessage.create({ content: [TextBlock.create({ text: "\u4f60\u597d\u4e16\u754c" })] });
      const firstUserTokens = first.agent.get(ContextSizeService).sizeOf(firstUser);
      const sampleToolTokens = first.agent.get(ContextSizeService).contextSize([]);
      context.pending.push(firstUser);
      expect(await piCompaction.estimateActiveSize()).toBe(firstUserTokens + sampleToolTokens);
      expect(await dshCompaction.estimateActiveSize()).toBe(firstUserTokens + sampleToolTokens);

      // Run one turn with measured input + cache + output usage
      first.provider.enqueue({
        text: "\u6536\u5230",
        usage: new LlmUsage()
          .set(InputTokensField, 1_000)
          .set(CacheReadTokensField, 4_000)
          .set(CacheWriteTokensField, 500)
          .set(OutputTokensField, 200),
      });
      await first.agent.get(AgentLoop).run();

      // Anchor = 1000 + 4000 + 500 + 200 = 5700; tools are already inside measured input (no double count)
      expect(await piCompaction.estimateActiveSize()).toBe(5_700);
      expect(await dshCompaction.estimateActiveSize()).toBe(5_700);

      // Append trailing tool result after anchor -> measured + trailing estimate
      const toolResult = ToolResultMessage.create({
        toolCallId: "call_1" as never,
        toolName: "read_file",
        content: [TextBlock.create({ text: "\u8fd4\u56de\u7ed3\u679c" })],
      });
      const toolResultTokens = first.agent.get(ContextSizeService).sizeOf(toolResult);
      context.pending.push(toolResult);
      expect(await piCompaction.estimateActiveSize()).toBe(5_700 + toolResultTokens);
      expect(await dshCompaction.estimateActiveSize()).toBe(5_700 + toolResultTokens);

      // Model mismatch invalidates anchor and falls back to heuristic + tools
      const history: (typeof firstUser)[] = [];
      for await (const { message } of context.readBackward()) history.push(message as never);
      history.reverse();
      const allMessages = [...history, ...context.pending];
      const modelSelection = first.agent.get(ModelSelectionService);
      modelSelection.select(brand<ModelId>("other-model"));
      const switched = first.agent.get(ContextSizeService).contextSize(allMessages);
      expect(switched).toBe(firstUserTokens + 200 + toolResultTokens + sampleToolTokens);
      modelSelection.select(brand<ModelId>("mock"));

      // pruneToolResults strips MeasuredContextField so retained slice messages cannot anchor
      const postCompact = first.agent
        .get(ContextSizeService)
        .contextSize(pruneToolResults(allMessages));
      expect(postCompact).toBe(firstUserTokens + 200 + toolResultTokens + sampleToolTokens);

      context.commit();
      await first.db.flush();
    } finally {
      first.root.dispose();
      await first.db.close();
    }

    // Reopen from SQLite and verify MeasuredContextField persisted
    const reopened = await openScope();
    try {
      expect(await reopened.agent.get(PiCompactionService).estimateActiveSize()).toBe(5_708);
      expect(await reopened.agent.get(DshCompactionService).estimateActiveSize()).toBe(5_708);
    } finally {
      reopened.root.dispose();
      await reopened.db.close();
    }
  } finally {
    await harness.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
