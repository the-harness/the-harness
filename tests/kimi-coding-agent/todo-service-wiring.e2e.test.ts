import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";

function createTempDir(prefix: string): string {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  return mkdtempSync(join(artifacts, prefix));
}

describe("kimi-coding-agent preset KimiTodoService wiring", () => {
  it("provides KimiTodoService and wires TodoList tool in preset setup", async () => {
    const dir = createTempDir("kimi-todo-wiring-");
    const modules = await createHarnessModules();
    try {
      const [
        agentLoopMod,
        contextMod,
        contextSizeMod,
        cwdMod,
        di,
        kimiPresetMod,
        kimiTodoMod,
        linkedTreeMod,
        mcpMod,
        modelProviderMod,
        modelSelectionMod,
        skillsMod,
        sqliteMod,
        toolCallMod,
        webSearchMod,
      ] = await Promise.all([
        modules.load<typeof import("../../packages/agent-loop/src/index.ts")>(
          "/packages/agent-loop/src/index.ts",
        ),
        modules.load<typeof import("../../packages/context/src/index.ts")>(
          "/packages/context/src/index.ts",
        ),
        modules.load<typeof import("../../packages/context-size/src/index.ts")>(
          "/packages/context-size/src/index.ts",
        ),
        modules.load<typeof import("../../packages/cwd/src/index.ts")>(
          "/packages/cwd/src/index.ts",
        ),
        modules.load<typeof import("../../packages/di/src/index.ts")>("/packages/di/src/index.ts"),
        modules.load<typeof import("../../packages/kimi-coding-agent/src/index.ts")>(
          "/packages/kimi-coding-agent/src/index.ts",
        ),
        modules.load<typeof import("../../packages/kimi-todo/src/index.ts")>(
          "/packages/kimi-todo/src/index.ts",
        ),
        modules.load<typeof import("../../packages/linked-tree/src/index.ts")>(
          "/packages/linked-tree/src/index.ts",
        ),
        modules.load<typeof import("../../packages/mcp/src/index.ts")>(
          "/packages/mcp/src/index.ts",
        ),
        modules.load<typeof import("../../packages/model-provider/src/index.ts")>(
          "/packages/model-provider/src/index.ts",
        ),
        modules.load<typeof import("../../packages/model-selection/src/index.ts")>(
          "/packages/model-selection/src/index.ts",
        ),
        modules.load<typeof import("../../packages/skills/src/index.ts")>(
          "/packages/skills/src/index.ts",
        ),
        modules.load<typeof import("../../packages/sqlite/src/index.ts")>(
          "/packages/sqlite/src/index.ts",
        ),
        modules.load<typeof import("../../packages/tool-call/src/index.ts")>(
          "/packages/tool-call/src/index.ts",
        ),
        modules.load<typeof import("../../packages/web-search/src/index.ts")>(
          "/packages/web-search/src/index.ts",
        ),
      ]);

      const root = di.Scope.createRoot();
      root.provideAll([
        di.createDescriptor(sqliteMod.SqliteService, { path: join(dir, "kimi.db") }),
        linkedTreeMod.LinkedTree,
        mcpMod.McpService,
        modelProviderMod.ModelProviderManager,
        webSearchMod.WebSearchService,
      ]);
      await root.ready();

      try {
        const sessionScope = root.createChild({ id: "session:kimi-todo" });
        sessionScope.provideAll([
          di.createDescriptor(cwdMod.CwdService, dir),
          contextMod.Context,
          contextSizeMod.ContextSizeService,
          modelSelectionMod.ModelSelectionService,
          skillsMod.SkillsService,
          toolCallMod.ToolCallService,
          agentLoopMod.AgentLoop,
        ]);

        const preset = kimiPresetMod.createKimiCodingAgentPreset();
        sessionScope.setup(() => {
          preset.prepare();
          preset.setup();
        });
        await sessionScope.ready();

        const todoService = sessionScope.get(kimiTodoMod.KimiTodoService);
        expect(todoService.todos).toEqual([]);

        const toolCall = sessionScope.get(toolCallMod.ToolCallService);
        const todoTool = toolCall.tools.find((tool) => tool.name === "TodoList");
        expect(todoTool).toBeDefined();

        await todoTool!.execute(
          { todos: [{ title: "Verify KimiTodoService wiring", status: "in_progress" }] },
          new AbortController().signal,
        );
        expect(todoService.todos).toEqual([
          { title: "Verify KimiTodoService wiring", status: "in_progress" },
        ]);
      } finally {
        root.dispose();
      }
    } finally {
      await modules.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
