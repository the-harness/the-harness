import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brand } from "@harness/brand";
import type { AgentPresetId } from "../../packages/agent-preset/src/types.ts";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import { afterAll, describe, expect, it } from "vite-plus/test";
import * as agentLoop from "../../packages/agent-loop/src/index.ts";
import * as preset from "../../packages/agent-preset/src/index.ts";
import * as agentsMd from "../../packages/agents-md/src/index.ts";
import * as compactionNoticeSetups from "../../packages/compaction-notice/src/setups.ts";
import * as context from "../../packages/context/src/index.ts";
import * as contextSize from "../../packages/context-size/src/index.ts";
import * as contextSizeSetups from "../../packages/context-size/src/setups.ts";
import * as cwd from "../../packages/cwd/src/index.ts";
import * as di from "../../packages/di/src/index.ts";
import * as executorManager from "../../packages/executor-manager/src/index.ts";
import * as fs from "../../packages/fs/src/index.ts";
import * as fsNode from "../../packages/fs-node/src/index.ts";
import * as fsNodeSetups from "../../packages/fs-node/src/setups.ts";
import * as identity from "../../packages/harness-identity/src/index.ts";
import * as linkedTree from "../../packages/linked-tree/src/index.ts";
import * as mcp from "../../packages/mcp/src/index.ts";
import * as mcpSetups from "../../packages/mcp/src/setups.ts";
import * as modelProvider from "../../packages/model-provider/src/index.ts";
import * as modelSelection from "../../packages/model-selection/src/index.ts";
import * as piCodingAgent from "../../packages/pi-coding-agent/src/index.ts";
import * as piCompaction from "../../packages/pi-compaction/src/index.ts";
import * as piCompactionSetups from "../../packages/pi-compaction/src/setups.ts";
import * as piPrompt from "../../packages/pi-prompt/src/index.ts";
import * as piPromptSetups from "../../packages/pi-prompt/src/setups.ts";
import * as piToolsSetups from "../../packages/pi-tools/src/setups.ts";
import * as digest from "../../packages/session-digest/src/index.ts";
import * as skills from "../../packages/skills/src/index.ts";
import * as sqlite from "../../packages/sqlite/src/index.ts";
import * as stream from "../../packages/stream/src/index.ts";
import * as toolCall from "../../packages/tool-call/src/index.ts";
import * as toolCallSetups from "../../packages/tool-call/src/setups.ts";
import * as variants from "../../packages/variants/src/index.ts";
import * as modelInputModule from "../../packages/model-input/src/index.ts";

const m: Record<string, any> = {
  di,
  sqlite,
  identity,
  linkedTree,
  context,
  contextSize,
  cwd,
  agentsMd,
  skills,
  toolCall,
  toolCallSetups,
  agentLoop,
  mcp,
  mcpSetups,
  compactionNoticeSetups,
  contextSizeSetups,
  piCompaction,
  piCompactionSetups,
  piPrompt,
  piPromptSetups,
  piToolsSetups,
  piCodingAgent,
  preset,
  variants,
  fs,
  fsNode,
  fsNodeSetups,
  executorManager,
  modelProvider,
  modelSelection,
  digest,
  stream,
};

const tempDirs: string[] = [];

afterAll(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function setupSessionScope(setupFn: () => void) {
  const dir = mkdtempSync(join(tmpdir(), "harness-pi-flat-"));
  tempDirs.push(dir);
  const { di, sqlite, identity, linkedTree, context, contextSize, cwd, agentsMd, skills, toolCall, agentLoop, mcp, piCompaction, executorManager, modelProvider, modelSelection, digest, stream, fs, fsNode, fsNodeSetups } = m;
  const root = di.Scope.createRoot();
  root.provideAll([
    di.createDescriptor(sqlite.SqliteService, { path: ":memory:" }),
    identity.HarnessIdentityService,
    linkedTree.LinkedTree,
    modelProvider.ModelProviderManager,
    executorManager.ExecutorManager,
    mcp.McpService,
    digest.SessionDigestStore,
    stream.StreamClientService,
    fs.FsService,
    fsNode.NodeFsService,
  ]);
  root.setup(() => {
    fsNodeSetups.useLocalOsFsProvider();
  });

  const sessionId = brand<SessionId>("test-session");
  const child = root.createChild({ id: sessionId });
  child.provideAll([
    di.createDescriptor(cwd.CwdService, dir),
    di.createDescriptor(digest.SessionDigestService, { id: sessionId }),
    context.Context,
    contextSize.ContextSizeService,
    agentsMd.AgentsMdService,
    skills.SkillsService,
    toolCall.ToolCallService,
    piCompaction.PiCompactionService,
    [modelInputModule.ModelInput, piCompaction.PiModelInput],
    agentLoop.AgentLoop,
    modelSelection.ModelSelectionService,
  ]);
  child.setup(setupFn);
  return { root, child, dispose: () => root.dispose() };
}

describe("pi-coding-agent flat atomic wiring", () => {
  it("registers all expected Pi tools and prompt sections by default, and leaves zero residue when lines are deleted", async () => {
    const full = setupSessionScope(() => {
      m.piCodingAgent.PiCodingAgentPreset.create().setup();
    });
    try {
      await full.root.ready();
      const tools = full.child.get(m.toolCall.ToolCallService).tools.map((t: { name: string }) => t.name);
      expect(tools).toEqual(["read", "bash", "edit", "write"]);
      const sections = full.child.get(m.piPrompt.PiPromptService).readSections();
      expect(sections.tools).toContain("- write:");
      expect(sections.tools).toContain("- edit:");
      expect(sections.tools).toContain("- bash:");
      expect(sections.rules).toContain("Use write only for new files");
      expect(sections.rules).toContain("Use edit for targeted changes");
    } finally {
      full.dispose();
    }

    // Flat copy of PiCodingAgentPreset.setup() with useWriteTool, useEditTool, useBashTool, useMcp deleted.
    @m.variants.variant("test:pi-flat:readonly")
    class FlatReadOnlyPreset extends m.preset.AgentPreset {
      override readonly id = brand<AgentPresetId>("flat-readonly");
      override readonly name = "Flat Read-Only Pi";
      override readonly description = "Read-only Pi preset";
      override readonly icon = { src: "" };
      override setup(): void {
        m.di.useServices([m.piPrompt.PiPromptService]);
        m.compactionNoticeSetups.useCompactionNotice();
        m.contextSizeSetups.useContextSize();
        m.piPromptSetups.usePiAgentsMdSearchDir();
        m.piPromptSetups.usePiUserSkillsRoot();
        m.piPromptSetups.usePiProjectSkillsRoot();
        m.piPromptSetups.usePiPromptPrepareMessagesHook();
        m.piPromptSetups.usePiLegacyPromptCompactionFilterHook();
        m.piPromptSetups.usePiCompactionBudgetHook();
        m.piCompactionSetups.useCompactionHandleErrorHook();
        m.toolCallSetups.useToolCallDeclarationsHook();
        m.toolCallSetups.useToolCallBatchDedupHook();
        m.toolCallSetups.useToolCallExecuteHook();
        m.toolCallSetups.useToolCallCompaction();
        m.piToolsSetups.usePiExecutorTargets(() => {
          m.piToolsSetups.useReadTool();
          m.piToolsSetups.useGrepTool();
          m.piToolsSetups.useFindTool();
          m.piToolsSetups.useLsTool();
        });
      }
    }

    const readonlyScope = setupSessionScope(() => {
      FlatReadOnlyPreset.create().setup();
    });
    try {
      await readonlyScope.root.ready();
      const toolService = readonlyScope.child.get(m.toolCall.ToolCallService);
      const tools = toolService.tools.map((t: { name: string }) => t.name);
      expect(tools).toEqual(["read", "grep", "find", "ls"]);
      expect(tools).not.toContain("write");
      expect(tools).not.toContain("edit");
      expect(tools).not.toContain("bash");

      const sections = readonlyScope.child.get(m.piPrompt.PiPromptService).readSections();
      expect(sections.tools).toContain("- read:");
      expect(sections.tools).not.toContain("- write:");
      expect(sections.tools).not.toContain("- edit:");
      expect(sections.tools).not.toContain("- bash:");
      expect(sections.rules).not.toContain("Use write");
      expect(sections.rules).not.toContain("Use edit");
      expect(sections.rules).not.toContain("PI_*");
    } finally {
      readonlyScope.dispose();
    }
  });
});
