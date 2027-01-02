import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentPresetId } from "../../packages/agent-preset/src/types.ts";
import type { SessionId } from "../../packages/session-manager/src/types.ts";
import { expect, it } from "vite-plus/test";
import { createHarnessModules } from "../helpers/harness-modules.ts";
import { stubServerEnv } from "../helpers/test-lifecycle.ts";

function asSessionId(id: string): SessionId {
  return id as SessionId;
}

function asPresetId(id: string): AgentPresetId {
  return id as AgentPresetId;
}

const EXTERNAL_REVIEWER_PRESET = `
import type { AgentPresetId } from "@harness/agent-preset/types";
import { brand } from "@harness/brand";
import { useSetupOverride } from "@harness/di";
import { PiCodingAgentPreset } from "@harness/pi-coding-agent";
import { useBashTool, useEditTool, useWriteTool } from "@harness/pi-tools/setups";
import { variant } from "@harness/variants";

@variant("test:external-reviewer:preset")
export class ExternalReviewerPreset extends PiCodingAgentPreset {
  override get id(): AgentPresetId {
    return brand<AgentPresetId>("external-reviewer");
  }

  override get name(): string {
    return "External Reviewer";
  }

  override get description(): string {
    return "Read-only reviewer derived from Pi via useSetupOverride";
  }

  override setup(): void {
    useSetupOverride(useWriteTool, () => {});
    useSetupOverride(useEditTool, () => {});
    useSetupOverride(useBashTool, () => {});
    super.setup();
  }
}

export default ExternalReviewerPreset;
`;

it("runs TestPreset, spawns a subagent from an external useSetupOverride preset, and restores it across restarts", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "harness-test-preset-data-"));
  const externalDir = mkdtempSync(join(tmpdir(), "harness-external-preset-"));
  const externalPresetPath = join(externalDir, "reviewer.ts");
  writeFileSync(externalPresetPath, EXTERNAL_REVIEWER_PRESET, "utf8");

  const parentSessionId = asSessionId("test-preset-parent");
  let childSessionId!: SessionId;

  stubServerEnv({ HARNESS_DATA_DIR: dataDir, HARNESS_MOCK_LLM: "1" });

  try {
    // Phase 1: start web server, verify TestPreset tools, and create a subagent using the external presetPath.
    const modules1 = await createHarnessModules({ isolated: true });
    try {
      const [
        web,
        sessionsMod,
        digestMod,
        presetMod,
        scratchMod,
        sqliteMod,
        toolCallMod,
        llmMod,
        subagentMod,
        modelSelMod,
        modelProviderMod,
        mockLlmMod,
      ] = await Promise.all([
        modules1.load<typeof import("../../apps/web/src/server/scope.ts")>(
          "/apps/web/src/server/scope.ts",
        ),
        modules1.load<typeof import("../../packages/session-manager/src/index.ts")>(
          "/packages/session-manager/src/index.ts",
        ),
        modules1.load<typeof import("../../packages/session-digest/src/index.ts")>(
          "/packages/session-digest/src/index.ts",
        ),
        modules1.load<typeof import("../../packages/agent-preset/src/index.ts")>(
          "/packages/agent-preset/src/index.ts",
        ),
        modules1.load<typeof import("../../packages/scratch-workspace/src/index.ts")>(
          "/packages/scratch-workspace/src/index.ts",
        ),
        modules1.load<typeof import("../../packages/sqlite/src/index.ts")>(
          "/packages/sqlite/src/index.ts",
        ),
        modules1.load<typeof import("../../packages/tool-call/src/index.ts")>(
          "/packages/tool-call/src/index.ts",
        ),
        modules1.load<typeof import("../../packages/llm/src/index.ts")>(
          "/packages/llm/src/index.ts",
        ),
        modules1.load<typeof import("../../packages/subagent/src/index.ts")>(
          "/packages/subagent/src/index.ts",
        ),
        modules1.load<typeof import("../../packages/model-selection/src/index.ts")>(
          "/packages/model-selection/src/index.ts",
        ),
        modules1.load<typeof import("../../packages/model-provider/src/index.ts")>(
          "/packages/model-provider/src/index.ts",
        ),
        modules1.load<typeof import("../../packages/mock-llm/src/index.ts")>(
          "/packages/mock-llm/src/index.ts",
        ),
      ]);

      const root = web.createServerScope({ mockLlm: true });
      const db = root.get(sqliteMod.SqliteService);
      try {
        await root.ready();
        const scratch = root.get(scratchMod.ScratchWorkspaceService).ensure();
        const digestStore = root.get(digestMod.SessionDigestStore);
        const sessionManager = root.get(sessionsMod.SessionManager);
        const presetRegistry = root.get(presetMod.AgentPresetRegistry);

        const testPreset = presetRegistry.presets.get(asPresetId("the-agent-preset"));
        expect(testPreset).toBeDefined();

        const mockModel = root.get(modelProviderMod.ModelProviderManager).models[0];
        expect(mockModel).toBeDefined();

        const mockProvider = root
          .get(modelProviderMod.ModelProviderManager)
          .providers.get("mock" as any)
          ?.get(modelProviderMod.ModelProvider);
        expect(mockProvider).toBeInstanceOf(mockLlmMod.ScriptedMockLlmProvider);
        (mockProvider as any).enqueue(() => "");

        digestStore.initSession(parentSessionId, scratch.id);
        digestStore.get(parentSessionId).set(presetMod.sessionPresetField, testPreset!);
        digestStore.get(parentSessionId).set(modelSelMod.sessionModelIdField, mockModel!.id);
        await sessionManager.create({ id: parentSessionId });
        const parentScope = sessionManager.sessions.get(parentSessionId)!.scope;
        await parentScope.ready();

        const parentToolNames = parentScope.get(toolCallMod.ToolCallService).tools.map((t) => t.name);
        expect(parentToolNames).toContain("run_code");
        for (const name of ["read", "write", "edit", "bash", "subagent", "skill"]) {
          expect(parentToolNames).not.toContain(name);
        }

        const runCodeTool = parentScope
          .get(toolCallMod.ToolCallService)
          .tools.find((t) => t.name === "run_code")!;
        await runCodeTool.invoke(
          llmMod.ToolCallBlock.create({
            id: "call-1",
            name: "run_code",
            arguments: `// @run_code: {"description": "Spawn reviewer subagent"}\nawait AgentTeam.run(${JSON.stringify({
              name: "reviewer",
              prompt: "Say hello",
              presetPath: externalPresetPath,
            })});`,
          }),
          {
            callId: "call-1" as any,
            abortSignal: new AbortController().signal,
            reportOutput: () => {},
          } as any,
        );

        const child = parentScope.get(subagentMod.SubagentService).get("reviewer");
        expect(child).toBeDefined();
        childSessionId = child!.id;

        const childScope = sessionManager.sessions.get(childSessionId)!.scope;
        await childScope.ready();
        const childToolNames = childScope.get(toolCallMod.ToolCallService).tools.map((t) => t.name);
        expect(childToolNames).toContain("read");
        expect(childToolNames).not.toContain("write");
        expect(childToolNames).not.toContain("edit");
        expect(childToolNames).not.toContain("bash");
        expect(childToolNames).not.toContain("subagent");

        await db.flush();
      } finally {
        root.dispose();
        await db.close();
      }
    } finally {
      await modules1.close();
    }

    // Phase 2: restart in a fresh module graph and verify the external subagent preset restores lazily.
    const modules2 = await createHarnessModules({ isolated: true });
    try {
      const [web, sessionsMod, digestMod, presetMod, sqliteMod, toolCallMod] = await Promise.all([
        modules2.load<typeof import("../../apps/web/src/server/scope.ts")>(
          "/apps/web/src/server/scope.ts",
        ),
        modules2.load<typeof import("../../packages/session-manager/src/index.ts")>(
          "/packages/session-manager/src/index.ts",
        ),
        modules2.load<typeof import("../../packages/session-digest/src/index.ts")>(
          "/packages/session-digest/src/index.ts",
        ),
        modules2.load<typeof import("../../packages/agent-preset/src/index.ts")>(
          "/packages/agent-preset/src/index.ts",
        ),
        modules2.load<typeof import("../../packages/sqlite/src/index.ts")>(
          "/packages/sqlite/src/index.ts",
        ),
        modules2.load<typeof import("../../packages/tool-call/src/index.ts")>(
          "/packages/tool-call/src/index.ts",
        ),
      ]);

      const root = web.createServerScope({ mockLlm: true });
      const db = root.get(sqliteMod.SqliteService);
      try {
        await root.ready();
        const childSession = root.get(sessionsMod.SessionManager).sessions.get(childSessionId);
        expect(childSession).toBeDefined();
        await childSession!.scope.ready();

        const restoredPreset = root
          .get(digestMod.SessionDigestStore)
          .digests.get(childSessionId)
          ?.get(presetMod.sessionPresetField);
        expect(restoredPreset?.id).toBe("external-reviewer");
        expect(presetMod.AgentPreset.isFallback(restoredPreset!)).toBe(false);

        const restoredToolNames = childSession!.scope
          .get(toolCallMod.ToolCallService)
          .tools.map((t) => t.name);
        expect(restoredToolNames).toContain("read");
        expect(restoredToolNames).not.toContain("write");
        expect(restoredToolNames).not.toContain("edit");
        expect(restoredToolNames).not.toContain("bash");
      } finally {
        root.dispose();
        await db.close();
      }
    } finally {
      await modules2.close();
    }
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(externalDir, { recursive: true, force: true });
  }
}, 60_000);
