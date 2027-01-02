import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import * as agentLoopMod from "../../packages/agent-loop/src/index.ts";
import * as contextSizeMod from "../../packages/context-size/src/index.ts";
import * as contextMod from "../../packages/context/src/index.ts";
import * as cwdMod from "../../packages/cwd/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as kimiPresetMod from "../../packages/kimi-coding-agent/src/index.ts";
import * as kimiTodoMod from "../../packages/kimi-todo/src/index.ts";
import * as linkedTreeMod from "../../packages/linked-tree/src/index.ts";
import * as mcpMod from "../../packages/mcp/src/index.ts";
import * as modelProviderMod from "../../packages/model-provider/src/index.ts";
import * as modelSelectionMod from "../../packages/model-selection/src/index.ts";
import * as skillsMod from "../../packages/skills/src/index.ts";
import * as sqliteMod from "../../packages/sqlite/src/index.ts";
import * as toolCallMod from "../../packages/tool-call/src/index.ts";
import * as webSearchMod from "../../packages/web-search/src/index.ts";
import * as modelInputModule from "../../packages/model-input/src/index.ts";
function createTempDir(prefix: string): string {
  const artifacts = join(process.cwd(), "temp", "artifacts");
  mkdirSync(artifacts, { recursive: true });
  return mkdtempSync(join(artifacts, prefix));
}

describe("kimi-coding-agent preset KimiTodoService wiring", () => {
  it("provides KimiTodoService and wires TodoList tool in preset setup", async () => {
    const dir = createTempDir("kimi-todo-wiring-");
    try {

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
          modelInputModule.ModelInput, agentLoopMod.AgentLoop,
        ]);

        const preset = kimiPresetMod.KimiCodingAgentPreset.create();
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

        await toolCall.execute([
          llmMod.ToolCallBlock.create({
            id: "todo-1" as never,
            name: "TodoList",
            arguments: JSON.stringify({
              todos: [{ title: "Verify KimiTodoService wiring", status: "in_progress" }],
            }),
          }),
        ]);
        expect(todoService.todos).toEqual([
          { title: "Verify KimiTodoService wiring", status: "in_progress" },
        ]);
      } finally {
        root.dispose();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
